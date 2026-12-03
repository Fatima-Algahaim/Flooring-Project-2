'use strict';

function createQuoteWorkspace({ onChange }) {
    const ui = workflowUI;
    const byId = (id) => document.getElementById(id);
    const panel = byId('quotes-panel');
    const detail = byId('quote-detail');
    const detailError = byId('quote-detail-error');
    const detailBody = byId('quote-detail-content');
    const versionField = byId('quote-version');
    const versionBody = byId('quote-version-content');
    const editor = byId('quote-editor');
    const form = byId('quote-form');
    const lines = byId('quote-lines');
    const saveButton = byId('save-quote');
    const responseForm = byId('quote-response-form');
    const responseButton = responseForm.querySelector('[type="submit"]');
    const totalsLabels = [['materialCost', 'Material cost'], ['laborCost', 'Labor cost'], ['otherCharges', 'Other charges'],
        ['discount', 'Discount'], ['totalPrice', 'Total quoted price']];
    const editableStatuses = ['pending', 'quoted', 'negotiating'];
    let detailRequest;
    let versionRequest;
    let editorRequest;
    let context;
    let versions = [];
    let selectedQuote;
    let catalogEntry;
    let products = new Map();
    let saving = false;
    let replying = false;

    const catalog = ui.catalog({
        panel, endpoint: '/api/admin/quotes', collection: 'quotes', heading: 'Quote catalog', searchHint: 'Customer, request ID, or quote ID',
        stats: { total: 'Total Quotes', pending: 'Pending Quotes', accepted: 'Accepted Quotes', rejected: 'Rejected Quotes', negotiating: 'Requests Under Negotiation' },
        statuses: ['pending', 'accepted', 'rejected', 'superseded', 'canceled'],
        headers: ['Quote ID', 'Request ID', 'Customer', 'Service address', 'Version', 'Materials', 'Labor', 'Other charges',
            'Discount', 'Total', 'Proposed installation', 'Quote date', 'Status'],
        render: (entry) => [`#${entry.requestId}`, entry.customerName, entry.serviceAddress, String(entry.versionNumber),
            ...totalsLabels.map(([key]) => ui.money.format(entry[key] ?? 0)), ui.formatDate(entry.installationDate),
            ui.formatDate(entry.quoteDate, true), ui.badge(entry.status)],
        onOpen: (entry) => openRequest(entry.requestId, { quoteId: entry.quoteId })
    });
    const urlFor = (id) => `/api/admin/requests/${id}`;

    function renderContext() {
        const { request, rooms, totalSquareFootage } = context;
        const project = ui.card('Project request', ui.fields([
            ['Request', `#${request.requestId}`], ['Customer', `${request.customer.firstName} ${request.customer.lastName}`],
            ['Service address', request.serviceAddress], ['Budget', ui.money.format(request.budget)],
            ['Preferred start', ui.formatDate(request.preferredStartDate)], ['Preferred end', ui.formatDate(request.preferredEndDate)],
            ['Total area', `${ui.number.format(totalSquareFootage)} sq ft`], ['Status', ui.badge(request.status)]
        ]));
        const roomCards = rooms.map((room) => {
            const size = [room.length, room.width].every(value => value != null)
                ? `${ui.number.format(room.length)} × ${ui.number.format(room.width)}` : '—';
            const roomBody = ui.make('div', null, 'workflow-room');
            roomBody.append(ui.make('h4', room.roomName), ui.fields([
                ['Dimensions', size], ['Area', `${ui.number.format(room.squareFootage)} sq ft`],
                ['Requested flooring', room.product?.productName], ['Existing flooring', room.currentFlooring],
                ['Removal', room.removalRequired == null ? 'Not specified' : room.removalRequired ? 'Required' : 'Not required'],
                ['Installation pattern', room.installationPattern]
            ]));
            return roomBody;
        });
        return [project, ui.card('Requested rooms', ...(roomCards.length ? roomCards : [ui.make('p', 'No rooms were added.')]))];
    }

    function renderTimeline(messages) {
        const timeline = byId('quote-timeline');
        if (!messages.length) {
            timeline.replaceChildren(ui.make('p', 'No negotiation messages yet.'));
            return;
        }
        const list = ui.make('ol');
        for (const message of messages) {
            const item = ui.make('li', null, 'request-detail-card');
            const heading = ui.make('div', null, 'workflow-section-bar');
            heading.append(ui.make('strong', message.sender === 'client' ? 'Customer' : 'Anna Johnson'),
                ui.make('span', ui.formatDate(message.createdAt, true), 'workflow-meta'));
            const related = [
                message.versionNumber == null ? null : `Quote version ${message.versionNumber}`,
                message.proposedPrice == null ? null : `Proposed price ${ui.money.format(message.proposedPrice)}`
            ].filter(Boolean).join(' · ');
            item.append(heading, ui.make('p', message.message, 'workflow-message'));
            if (related) item.append(ui.make('p', related, 'workflow-meta'));
            list.append(item);
        }
        timeline.replaceChildren(list);
    }

    function renderQuote(quote) {
        const metadata = ui.card('Quote agreement', ui.fields([
            ['Quote ID', `#${quote.quoteId}`], ['Version', String(quote.versionNumber)], ['Status', ui.badge(quote.status)],
            ['Quote date', ui.formatDate(quote.quoteDate, true)], ['Proposed start', ui.formatDate(quote.installationDate)],
            ['Proposed end', ui.formatDate(quote.installationEndDate)], ['Accepted', ui.formatDate(quote.acceptedAt, true)],
            ['Notes', quote.notes]
        ]));
        const cost = ui.card('Quote totals', ui.fields(totalsLabels.map(([key, title]) => [title, ui.money.format(quote[key] ?? 0)])));
        const summary = ui.make('div', null, 'request-detail-grid');
        summary.append(metadata, cost);
        const items = ui.make('div', null, 'workflow-item-grid');
        for (const item of quote.items) {
            items.append(ui.card(item.description, ui.fields([
                ['Type', quoteMath.types[item.itemType]?.label || ui.label(item.itemType)], ['Room', item.roomName],
                ['Flooring product', item.productName], ['Quantity', ui.number.format(item.quantity)],
                ['Waste', `${ui.number.format(item.wastePercentage ?? 0)}%`],
                ['Estimated area', item.estimatedSqft == null ? null : `${ui.number.format(item.estimatedSqft)} sq ft`],
                ['Pricing unit', item.pricingUnit], ['Unit price', ui.money.format(item.unitPrice)], ['Subtotal', ui.money.format(item.subtotal)]
            ])));
        }
        versionBody.replaceChildren(summary, items);
    }

    function setEditorAction() {
        const button = byId('open-quote-editor');
        const eligible = context && editableStatuses.includes(context.request.status);
        button.hidden = !eligible || (versions.length > 0 && !selectedQuote?.isCurrent);
        button.textContent = versions.length ? 'Create Revision' : 'Create Quote';
    }

    async function chooseVersion(quoteId) {
        versionRequest?.abort();
        selectedQuote = null;
        setEditorAction();
        if (!quoteId) {
            versionBody.replaceChildren(ui.make('p', 'No quotes have been created for this request.'));
            return;
        }
        const controller = new AbortController();
        versionRequest = controller;
        versionBody.replaceChildren(ui.make('p', 'Loading selected quote…'));
        try {
            const result = await ui.request(`/api/admin/quotes/${quoteId}`, { signal: controller.signal });
            if (controller.signal.aborted) return;
            selectedQuote = result;
            renderQuote(result);
        } catch (error) {
            if (!controller.signal.aborted) versionBody.replaceChildren(ui.make('p', error.message, 'notice error-notice'));
        }
        setEditorAction();
    }

    async function openRequest(requestId, { quoteId, compose = false, feedback } = {}) {
        detailRequest?.abort();
        versionRequest?.abort();
        const controller = new AbortController();
        detailRequest = controller;
        if (!detail.open) {
            catalogEntry = quoteId;
            detail.showModal();
        }
        detail.scrollTop = 0;
        context = null;
        versions = [];
        selectedQuote = null;
        byId('quote-detail-title').textContent = `Quotes for Request #${requestId}`;
        ui.notice(detailError, '');
        ui.notice(byId('quote-detail-feedback'), feedback);
        byId('quote-loading').hidden = false;
        detailBody.hidden = true;
        const url = urlFor(requestId);
        const options = { signal: controller.signal };
        try {
            const [request, rooms, quoteList, timeline] = await Promise.all([
                ui.request(url, options), ui.request(`${url}/rooms`, options),
                ui.request(`${url}/quotes`, options), ui.request(`${url}/negotiations`, options)
            ]);
            if (controller.signal.aborted || !detail.open) return;
            context = { request, ...rooms };
            versions = quoteList.quotes;
            byId('quote-request-context').replaceChildren(...renderContext());
            versionField.replaceChildren(...versions.map(version =>
                new Option(`Version ${version.versionNumber} · ${ui.label(version.status)}`, version.quoteId)));
            byId('quote-version-field').hidden = !versions.length;
            const preferred = versions.find(version => version.quoteId === quoteId) || versions[0];
            if (preferred) versionField.value = String(preferred.quoteId);
            responseForm.reset();
            ui.notice(byId('quote-response-error'), '');
            ui.notice(byId('quote-response-feedback'), '');
            responseForm.hidden = !editableStatuses.includes(request.status);
            renderTimeline(timeline.messages);
            detailBody.hidden = false;
            await chooseVersion(preferred?.quoteId);
            if (compose && !controller.signal.aborted && !preferred && editableStatuses.includes(request.status)) openEditor();
        } catch (error) {
            if (!controller.signal.aborted) ui.notice(detailError, error.message);
        } finally {
            if (!controller.signal.aborted) byId('quote-loading').hidden = true;
        }
    }

    function textSelect(label, name, options, value = '') {
        const wrapper = ui.make('label', label, 'product-field');
        const select = ui.make('select');
        select.name = name;
        select.append(...options.map(([key, caption]) => new Option(caption, key)));
        select.value = value ?? '';
        wrapper.append(select);
        return wrapper;
    }

    function makeLine(values = {}) {
        const item = ui.make('fieldset', null, 'request-detail-card workflow-line');
        const legend = ui.make('legend', 'Line item');
        const fields = ui.make('div', null, 'product-form-fields workflow-line-fields');
        const quantity = { min: '0.01', step: '0.01' };
        const amount = { min: '0', step: '0.01' };
        const defaultPrice = values.itemType === 'material' ? products.get(Number(values.productId))?.unitPrice : '';
        fields.append(
            textSelect('Type', 'itemType', Object.entries(quoteMath.types).map(([key, type]) => [key, type.label]), values.itemType || 'installation'),
            ui.input('Description', 'description', 'text', values.description, { required: '', maxlength: '255' }),
            textSelect('Room', 'roomId', [['', 'No room'], ...context.rooms.map(room => [room.roomId, room.roomName])], values.roomId),
            textSelect('Product', 'productId', [['', 'No product'], ...[...products.values()].map(product =>
                [product.productId, `${product.productName}${product.active ? '' : ' (Inactive)'}`])], values.productId),
            ui.input('Quantity', 'quantity', 'number', values.quantity, quantity),
            ui.input('Waste (%)', 'wastePercentage', 'number', values.wastePercentage ?? '0', { ...amount, max: '999.99' }),
            ui.input('Estimated area (sq ft)', 'estimatedSqft', 'number', values.estimatedSqft, amount),
            ui.input('Pricing unit', 'pricingUnit', 'text', values.pricingUnit, { maxlength: '30' }),
            ui.input('Unit price (USD)', 'unitPrice', 'number', values.unitPrice ?? defaultPrice, { ...amount, max: '99999999.99' })
        );
        const footer = ui.make('div', null, 'workflow-section-bar');
        const subtotal = ui.make('p', '', 'workflow-line-subtotal');
        const remove = ui.action('Remove Line', () => {
            item.remove();
            updatePreview();
        });
        footer.append(subtotal, remove);
        item.append(legend, fields, footer);
        item.addEventListener('change', (event) => {
            const room = context.rooms.find(room => room.roomId === Number(item.querySelector('[name="roomId"]').value));
            const type = item.querySelector('[name="itemType"]').value;
            const productField = item.querySelector('[name="productId"]');
            if (type === 'material' && ['roomId', 'itemType'].includes(event.target.name) && room?.product) {
                productField.value = String(room.product.productId);
            }
            if (['roomId', 'productId', 'itemType'].includes(event.target.name) && type === 'material') {
                const product = products.get(Number(productField.value));
                item.querySelector('[name="unitPrice"]').value = product?.unitPrice ?? '';
            }
            updatePreview();
        });
        lines.append(item);
        return item;
    }

    function lineInput(line) {
        const data = Object.fromEntries([...line.querySelectorAll('[name]')].map(field => [field.name, field.value]));
        return { ...data, roomId: data.roomId || null, productId: data.productId || null };
    }

    function calculateLine(line, index) {
        const raw = lineInput(line);
        const room = context.rooms.find(room => room.roomId === Number(raw.roomId));
        const product = products.get(Number(raw.productId));
        const material = raw.itemType === 'material';
        const normalizedUnit = product?.pricingUnit.trim().toLowerCase();
        const useComputedQuantity = material && ['sqft', 'box'].includes(normalizedUnit);
        const quantity = line.querySelector('[name="quantity"]');
        const area = line.querySelector('[name="estimatedSqft"]');
        const pricingUnit = line.querySelector('[name="pricingUnit"]');
        const price = line.querySelector('[name="unitPrice"]');
        line.querySelector('legend').textContent = `Line ${index + 1}`;
        line.querySelector('button').setAttribute('aria-label', `Remove line ${index + 1}`);
        line.querySelector('[name="wastePercentage"]').disabled = !material;
        quantity.readOnly = useComputedQuantity;
        quantity.required = !useComputedQuantity;
        area.readOnly = pricingUnit.readOnly = material;
        price.required = !material;
        price.placeholder = material && product ? `Catalog: ${ui.money.format(product.unitPrice)}` : '';

        if (material) pricingUnit.value = product?.pricingUnit ?? '';
        const subtotal = line.querySelector('.workflow-line-subtotal');
        try {
            const result = quoteMath.calculateItem(raw, room, product);
            if (useComputedQuantity) quantity.value = result.quantity;
            if (material) area.value = result.estimatedSqft ?? '';
            subtotal.textContent = `Subtotal ${ui.money.format(result.subtotal)}`;
            return { ...raw, ...result };
        } catch (error) {
            if (useComputedQuantity) quantity.value = '';
            if (material) area.value = '';
            subtotal.textContent = error.message;
            return null;
        }
    }

    function updatePreview() {
        if (!context) return [];
        const results = [...lines.children].map(calculateLine);
        const target = byId('quote-preview');
        if (!results.length || results.some(result => !result)) {
            target.replaceChildren(ui.make('p', 'Complete the line items to calculate the quote total.'));
            return [];
        }
        try {
            const totals = quoteMath.totals(results);
            target.replaceChildren(ui.fields(totalsLabels.map(([key, name]) => [name, ui.money.format(totals[key])])));
            return results;
        } catch (error) {
            target.replaceChildren(ui.make('p', error.message, 'notice error-notice'));
            return [];
        }
    }

    async function openEditor() {
        if (!context || saving || editor.open) return;
        editorRequest?.abort();
        const controller = new AbortController();
        editorRequest = controller;
        const base = selectedQuote;
        byId('quote-editor-title').textContent = base ? `Create Quote Version ${base.versionNumber + 1}` : 'Create Quote';
        byId('quote-editor-context').replaceChildren(...renderContext());
        byId('quote-revision-response').hidden = !base;
        ui.notice(byId('quote-save-error'), '');
        form.reset();
        lines.replaceChildren();
        byId('quote-preview').replaceChildren(ui.make('p', 'Loading catalog prices…'));
        form.elements.installationDate.value = base?.installationDate ?? context.request.preferredStartDate ?? '';
        form.elements.installationEndDate.value = base?.installationEndDate ?? context.request.preferredEndDate ?? '';
        form.elements.notes.value = base?.notes ?? '';
        saveButton.disabled = byId('add-quote-line').disabled = true;
        editor.showModal();

        try {
            const { products: activeProducts } = await ui.request('/api/products/available', { signal: controller.signal });
            const available = new Map(activeProducts.map(product => [product.productId, product]));
            const missing = [...new Set(context.rooms.map(room => room.product?.productId))].filter(id => id && !available.has(id));
            const requested = await Promise.all(missing.map(id => ui.request(`/api/admin/products/${id}`, { signal: controller.signal })));
            if (controller.signal.aborted || !editor.open) return;
            products = new Map([...activeProducts, ...requested].map(product => [product.productId, product]));
            if (base?.items.length) {
                for (const item of base.items) makeLine(item);
            } else if (context.rooms.length) {
                for (const room of context.rooms.slice(0, 100)) makeLine({
                    itemType: 'material', description: `Flooring for ${room.roomName}`, roomId: room.roomId, productId: room.product?.productId
                });
            } else {
                makeLine();
            }
            updatePreview();
            saveButton.disabled = byId('add-quote-line').disabled = false;
        } catch (error) {
            if (!controller.signal.aborted) ui.notice(byId('quote-save-error'), error.message);
        }
    }

    form.addEventListener('input', updatePreview);
    byId('add-quote-line').addEventListener('click', () => {
        if (lines.children.length >= 100) {
            ui.notice(byId('quote-save-error'), 'A quote can have up to 100 line items.');
            return;
        }
        const line = makeLine();
        updatePreview();
        line.querySelector('select').focus();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saving || !context) return;
        const requestId = context.request.requestId;
        const items = updatePreview();
        const errorNotice = byId('quote-save-error');
        if (!items.length) {
            ui.notice(errorNotice, 'Add valid line items and review the quote totals.');
            return;
        }
        const values = Object.fromEntries(new FormData(form));
        const body = {
            baseQuoteId: versions[0]?.quoteId ?? null,
            installationDate: values.installationDate, installationEndDate: values.installationEndDate, notes: values.notes,
            items: [...lines.children].map(lineInput)
        };
        if (values.responseMessage?.trim() || values.responsePrice) {
            body.response = { message: values.responseMessage, proposedPrice: values.responsePrice };
        }

        ui.notice(errorNotice, '');
        saving = saveButton.disabled = true;
        try {
            const result = await ui.request(`${urlFor(requestId)}/quotes`, { method: 'POST', body });
            editor.close();
            catalog.feedback(`Quote version ${result.versionNumber} saved.`);
            if (!panel.hidden) {
                catalog.load();
                await openRequest(requestId, { quoteId: result.quoteId, feedback: `Quote version ${result.versionNumber} saved.` });
            }
            onChange();
        } catch (error) {
            ui.notice(errorNotice, error.message);
            errorNotice.scrollIntoView({ block: 'nearest' });
        } finally {
            saving = saveButton.disabled = false;
        }
    });

    responseForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (replying || !context) return;
        const requestId = context.request.requestId;
        const body = { ...Object.fromEntries(new FormData(responseForm)), quoteId: selectedQuote?.quoteId ?? null };
        ui.notice(byId('quote-response-error'), '');
        ui.notice(byId('quote-response-feedback'), '');
        replying = responseButton.disabled = true;
        try {
            await ui.request(`${urlFor(requestId)}/negotiations`, { method: 'POST', body });
            const result = await ui.request(`${urlFor(requestId)}/negotiations`);
            if (detail.open && context?.request.requestId === requestId) {
                renderTimeline(result.messages);
                responseForm.reset();
                ui.notice(byId('quote-response-feedback'), 'Response saved to the negotiation history.');
            }
        } catch (error) {
            ui.notice(byId('quote-response-error'), error.message);
        } finally {
            replying = responseButton.disabled = false;
        }
    });

    versionField.addEventListener('change', () => chooseVersion(versionField.value));
    byId('open-quote-editor').addEventListener('click', openEditor);
    byId('close-quote').addEventListener('click', () => detail.close());
    byId('close-quote-editor').addEventListener('click', () => { if (!saving) editor.close(); });
    editor.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
    editor.addEventListener('close', () => { if (!editor.open) editorRequest?.abort(); });
    detail.addEventListener('close', () => {
        if (detail.open) return;
        detailRequest?.abort();
        versionRequest?.abort();
        catalog.restoreFocus(catalogEntry);
    });

    return {
        load: catalog.load,
        openRequest,
        leave() {
            catalog.stop();
            detailRequest?.abort();
            versionRequest?.abort();
            editorRequest?.abort();
            if (editor.open) editor.close();
            if (detail.open) detail.close();
        }
    };
}

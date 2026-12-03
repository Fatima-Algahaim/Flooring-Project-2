'use strict';

function createBillingWorkspace({ onChange }) {
    const ui = workflowUI;
    const view = billingUI;
    const byId = (id) => document.getElementById(id);
    const panel = byId('billing-panel');
    const endpoint = '/api/admin/bills';
    const detail = byId('bill-detail');
    const detailContent = byId('bill-detail-content');
    const detailLoading = byId('bill-detail-loading');
    const detailNotice = byId('bill-detail-error');
    const editor = byId('bill-editor');
    const form = byId('bill-form');
    const orderField = byId('bill-order-field');
    const orderSelect = byId('bill-order-select');
    const editorItems = byId('bill-editor-items');
    const editorContent = byId('bill-editor-content');
    const editorLoading = byId('bill-editor-loading');
    const editorError = byId('bill-editor-error');
    const addLine = byId('add-bill-item');
    const saveBill = byId('save-bill');
    const payment = byId('payment-editor');
    const paymentForm = byId('payment-form');
    const paymentError = byId('payment-error');
    const savePayment = byId('save-payment');
    let detailController;
    let editorController;
    let selected;
    let activeBillId;
    let revision;
    let draft;
    let saving = false;
    let paymentToken;

    const catalog = ui.catalog({
        panel, endpoint, collection: 'bills', recordId: 'billId', singular: 'bill', heading: 'Bill catalog',
        searchHint: 'Customer, bill ID, order ID, or address',
        stats: { total: 'Total Bills', outstanding: 'Outstanding Bills', partial: 'Partially Paid Bills', paid: 'Paid Bills', totalPayments: 'Total Payments Received' },
        statuses: ['unpaid', 'disputed', 'paid', 'superseded'],
        headers: ['Bill ID', 'Version', 'Customer', 'Order', 'Service address', 'Bill date', 'Due date', 'Original amount', 'Amount paid', 'Balance', 'Status'],
        render: (bill) => [
            `${bill.versionNumber}${bill.isCurrent ? ' · Current' : ''}`, bill.customerName, `#${bill.orderId}`, bill.serviceAddress,
            ui.formatDate(bill.billDate?.slice(0, 10)), ui.formatDate(bill.dueDate), ui.money.format(bill.totalAmount),
            ui.money.format(bill.amountPaid), ui.money.format(bill.remainingBalance), view.status(bill)
        ],
        empty: 'No bills yet. Create a bill for a completed installation.',
        toolbar: ui.action('Create Bill', openCreate, false),
        onOpen: (bill) => openBill(bill.billId)
    });
    const paymentMetric = panel.querySelector('.workflow-stats .stat-card:last-child .stat-value');
    paymentMetric.dataset.currency = 'USD';

    function renderBill(bill) {
        const grid = ui.make('div', null, 'request-detail-grid');
        grid.append(view.customer(bill), view.summary(bill));
        const versions = ui.make('div', null, 'billing-versions');
        for (const version of bill.versions) {
            const button = ui.action(`Version ${version.versionNumber} · Bill #${version.billId}${version.isCurrent ? ' (Current)' : ''}`,
                () => openBill(version.billId));
            if (version.billId === bill.billId) {
                button.setAttribute('aria-current', 'true');
                button.disabled = true;
            }
            versions.append(button);
        }
        const actions = ui.make('div', null, 'workflow-order-actions workflow-section-bar');
        if (bill.isCurrent && bill.status !== 'paid' && bill.status !== 'superseded' && Number(bill.remainingBalance) > 0) {
            actions.append(ui.action('Revise Bill', () => openRevision(bill)));
            if (['unpaid', 'disputed'].includes(bill.status) && !bill.hasVersionPayment) {
                actions.append(ui.action('Record Full Payment', () => openPayment(bill), false));
            }
        }
        detailContent.replaceChildren(grid, view.section('Bill versions', versions), view.section('Itemized charges', view.itemCards(bill.items)),
            view.section('Payment history', view.paymentCards(bill.payments)), actions);
    }

    async function openBill(billId, feedback) {
        detailController?.abort();
        const controller = new AbortController();
        detailController = controller;
        activeBillId = billId;
        selected = null;
        byId('bill-detail-title').textContent = `Bill #${billId}`;
        ui.notice(detailNotice, '');
        ui.notice(byId('bill-detail-feedback'), feedback);
        detailContent.hidden = true;
        detailLoading.hidden = false;
        if (!detail.open) detail.showModal();
        detail.scrollTop = 0;
        try {
            const bill = await ui.request(`${endpoint}/${billId}`, { signal: controller.signal });
            if (controller.signal.aborted || !detail.open) return;
            selected = bill;
            renderBill(bill);
            detailContent.hidden = false;
        } catch (error) {
            if (!controller.signal.aborted) ui.notice(detailNotice, error.message);
        } finally {
            if (!controller.signal.aborted) detailLoading.hidden = true;
        }
    }

    function resetEditor(isRevision) {
        editorController?.abort();
        form.reset();
        revision = null;
        draft = null;
        editorContent.hidden = true;
        editorLoading.hidden = true;
        orderField.hidden = orderSelect.disabled = isRevision;
        addLine.hidden = !isRevision;
        saveBill.disabled = true;
        saveBill.textContent = isRevision ? 'Save Revision' : 'Create Bill';
        byId('bill-editor-title').textContent = isRevision ? 'Revise Bill' : 'Create Bill';
        ui.notice(editorError, '');
        editorItems.replaceChildren();
        if (!editor.open) editor.showModal();
        editor.scrollTop = 0;
    }

    function updateTotals() {
        if (!revision) return null;
        const items = [...editorItems.querySelectorAll('fieldset')].map((line, index) => {
            line.querySelector('legend').textContent = `Charge ${index + 1}`;
            line.querySelector('button').setAttribute('aria-label', `Remove charge ${index + 1}`);
            return Object.fromEntries([...line.querySelectorAll('[name]')].map((field) => [field.name, field.value]));
        });
        try {
            const calculated = billMath.calculate(items);
            byId('bill-editor-totals').replaceChildren(view.totals(calculated));
            return calculated.items;
        } catch (error) {
            byId('bill-editor-totals').replaceChildren(ui.make('p', error.message));
            return null;
        }
    }

    function addItem(item = {}) {
        const group = ui.make('fieldset', null, 'product-form-fields workflow-line-fields request-detail-card');
        group.append(ui.make('legend', 'Charge'));
        const type = ui.make('label', 'Charge type', 'product-field');
        const select = ui.make('select');
        select.name = 'type';
        select.required = true;
        select.append(new Option('Choose a type', ''), ...Object.entries(billMath.types).map(([key, label]) => new Option(label, key)));
        select.value = item.type || '';
        type.append(select);
        group.append(type, ui.input('Description', 'description', 'text', item.description, { required: '', maxlength: '255' }),
            ui.input('Quantity', 'quantity', 'number', item.quantity ?? '1', { required: '', min: '0.01', step: '0.01' }),
            ui.input('Unit price (USD)', 'unitPrice', 'number', item.unitPrice, { required: '', min: '0', step: '0.01' }),
            ui.action('Remove Charge', () => { group.remove(); updateTotals(); }));
        editorItems.append(group);
        return select;
    }

    async function openCreate() {
        if (saving) return;
        resetEditor(false);
        orderSelect.replaceChildren(new Option('Choose a completed order', ''));
        orderSelect.disabled = true;
        editorLoading.textContent = 'Loading completed orders…';
        editorLoading.hidden = false;
        const controller = new AbortController();
        editorController = controller;
        try {
            const result = await ui.request(`${endpoint}/eligible-orders`, { signal: controller.signal });
            if (controller.signal.aborted) return;
            orderSelect.append(...result.orders.map((order) =>
                new Option(`#${order.orderId} · ${order.customerName} · ${order.serviceAddress}`, order.orderId)));
            orderSelect.disabled = !result.orders.length;
            if (!result.orders.length) ui.notice(editorError, 'There are no completed orders awaiting a bill.');
            else orderSelect.focus();
        } catch (error) {
            if (!controller.signal.aborted) ui.notice(editorError, error.message);
        } finally {
            if (!controller.signal.aborted) editorLoading.hidden = true;
        }
    }

    orderSelect.addEventListener('change', async () => {
        editorController?.abort();
        draft = null;
        saveBill.disabled = true;
        editorContent.hidden = true;
        ui.notice(editorError, '');
        if (!orderSelect.value) {
            editorLoading.hidden = true;
            return;
        }
        const controller = new AbortController();
        editorController = controller;
        editorLoading.textContent = 'Loading accepted quote charges…';
        editorLoading.hidden = false;
        try {
            const result = await ui.request(`${endpoint}/orders/${orderSelect.value}/draft`, { signal: controller.signal });
            if (controller.signal.aborted) return;
            draft = result;
            byId('bill-editor-context').replaceChildren(view.customer(result.order),
                ui.card('Agreed charges', ui.make('p', 'This first bill uses the itemized prices from the accepted quote.')));
            editorItems.replaceChildren(view.itemCards(result.items));
            byId('bill-editor-totals').replaceChildren(view.totals(result));
            editorContent.hidden = false;
            saveBill.disabled = false;
        } catch (error) {
            if (!controller.signal.aborted) ui.notice(editorError, error.message);
        } finally {
            if (!controller.signal.aborted) editorLoading.hidden = true;
        }
    });

    function openRevision(bill) {
        if (saving) return;
        resetEditor(true);
        revision = bill;
        form.elements.dueDate.value = bill.dueDate ?? '';
        form.elements.notes.value = bill.notes ?? '';
        byId('bill-editor-context').replaceChildren(view.customer(bill), ui.card('Version and payments', ui.fields([
            ['Current bill', `#${bill.billId} · Version ${bill.versionNumber}`],
            ['Next version', String(bill.versionNumber + 1)], ['Payments to carry forward', ui.money.format(bill.amountPaid)]
        ])));
        for (const item of bill.items) addItem(item);
        if (!bill.items.length) addItem();
        editorContent.hidden = false;
        updateTotals();
        saveBill.disabled = false;
    }

    addLine.addEventListener('click', () => {
        if (editorItems.children.length >= 100) {
            ui.notice(editorError, 'A bill can have up to 100 charge lines.');
            return;
        }
        addItem().focus();
        updateTotals();
    });
    editorItems.addEventListener('input', updateTotals);
    editorItems.addEventListener('change', updateTotals);

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saving || (!revision && !draft)) return;
        const body = { dueDate: form.elements.dueDate.value || null, notes: form.elements.notes.value };
        const url = revision ? `${endpoint}/${revision.billId}/revisions` : endpoint;
        if (revision) {
            body.items = updateTotals();
            if (!body.items) {
                ui.notice(editorError, 'Review the amounts and descriptions before saving.');
                editorError.scrollIntoView({ block: 'nearest' });
                return;
            }
        } else {
            body.orderId = draft.order.orderId;
        }
        ui.notice(editorError, '');
        saving = saveBill.disabled = true;
        try {
            const result = await ui.request(url, { method: 'POST', body });
            editor.close();
            const feedback = revision ? `Bill version ${result.versionNumber} saved.` : `Bill #${result.billId} created.`;
            catalog.feedback(feedback);
            onChange();
            if (!panel.hidden) {
                catalog.load();
                await openBill(result.billId, feedback);
            }
        } catch (error) {
            ui.notice(editorError, error.message);
            editorError.scrollIntoView({ block: 'nearest' });
        } finally {
            saving = saveBill.disabled = false;
        }
    });

    async function openPayment(bill) {
        if (saving || payment.open) return;
        paymentForm.reset();
        paymentForm.elements.amount.value = bill.remainingBalance;
        const token = crypto.randomUUID();
        paymentToken = token;
        savePayment.disabled = true;
        byId('payment-balance').textContent = `Remaining balance · ${ui.money.format(bill.remainingBalance)}`;
        byId('payment-clock').textContent = 'Loading the billing clock…';
        ui.notice(paymentError, '');
        payment.showModal();
        try {
            const { stamp, offsetMinutes } = await ui.request(`${endpoint}/payment-clock`);
            if (!payment.open || paymentToken !== token) return;
            const [date, time] = stamp.split('T');
            paymentForm.elements.paymentDate.max = date;
            paymentForm.elements.paymentDate.value = date;
            paymentForm.elements.paymentTime.value = time;
            const minutes = Math.abs(Number(offsetMinutes));
            const sign = offsetMinutes < 0 ? '−' : '+';
            const part = (n) => String(n).padStart(2, '0');
            byId('payment-clock').textContent = `Use the billing clock for dates and times (current offset UTC${sign}${part(Math.floor(minutes / 60))}:${part(minutes % 60)}).`;
            savePayment.disabled = false;
        } catch (error) {
            if (!payment.open || paymentToken !== token) return;
            byId('payment-clock').textContent = '';
            ui.notice(paymentError, error.message);
        }
    }

    paymentForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saving || savePayment.disabled || !selected) return;
        const billId = selected.billId;
        const body = { ...Object.fromEntries(new FormData(paymentForm)), idempotencyKey: paymentToken };
        saving = savePayment.disabled = true;
        ui.notice(paymentError, '');
        try {
            await ui.request(`${endpoint}/${billId}/payments`, { method: 'POST', body });
            payment.close();
            catalog.feedback('Payment recorded.');
            onChange();
            if (!panel.hidden) {
                catalog.load();
                await openBill(billId, 'Payment recorded.');
            }
        } catch (error) {
            ui.notice(paymentError, error.message);
        } finally {
            saving = savePayment.disabled = false;
        }
    });

    byId('close-bill-detail').addEventListener('click', () => detail.close());
    byId('cancel-bill-editor').addEventListener('click', () => { if (!saving) editor.close(); });
    byId('cancel-payment').addEventListener('click', () => { if (!saving) payment.close(); });
    for (const dialog of [editor, payment]) dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
    detail.addEventListener('close', () => {
        if (!detail.open) {
            detailController?.abort();
            catalog.restoreFocus(activeBillId);
        }
    });
    editor.addEventListener('close', () => { if (!editor.open) editorController?.abort(); });

    return {
        load: catalog.load,
        leave() {
            detailController?.abort();
            editorController?.abort();
            catalog.stop();
            for (const dialog of [payment, editor, detail]) if (dialog.open) dialog.close();
        }
    };
}

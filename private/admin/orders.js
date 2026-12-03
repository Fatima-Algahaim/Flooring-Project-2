'use strict';

function createOrderWorkspace({ onChange }) {
    const ui = workflowUI;
    const byId = (id) => document.getElementById(id);
    const panel = byId('orders-panel');
    const endpoint = '/api/admin/orders';
    const detail = byId('order-detail');
    const detailBody = byId('order-detail-content');
    const actionDialog = byId('order-action');
    const form = byId('order-action-form');
    const confirm = byId('confirm-order-action');
    const cancel = byId('cancel-order-action');
    let controller;
    let activeOrder;
    let activeId;
    let mode;
    let saving = false;

    const catalog = ui.catalog({
        panel, endpoint, collection: 'orders', heading: 'Order schedule', searchHint: 'Order ID, customer, or address',
        stats: { total: 'Total Orders', scheduled: 'Scheduled', inProgress: 'In Progress', completed: 'Completed', canceled: 'Canceled' },
        statuses: ['scheduled', 'in_progress', 'completed', 'canceled'],
        headers: ['Order ID', 'Request ID', 'Customer', 'Service address', 'Accepted quote', 'Agreed price',
            'Scheduled start', 'Expected completion', 'Status'],
        render: (entry) => [`#${entry.requestId}`, entry.customerName, entry.serviceAddress, `#${entry.quoteId}`,
            ui.money.format(entry.agreedPrice), ui.formatDate(entry.scheduledDate), ui.formatDate(entry.scheduledEndDate), ui.badge(entry.status)],
        onOpen: (entry) => openOrder(entry.orderId)
    });

    function roomItem(item) {
        return ui.card(item.roomName, ui.fields([
            ['Flooring', item.productName], ['Category', item.category],
            ['Planned area', `${ui.number.format(item.plannedSqft)} sq ft`],
            ['Estimated quantity', ui.number.format(item.estimatedQuantity)], ['Pricing unit', item.pricingUnit],
            ['Quoted unit price', ui.money.format(item.unitPrice)],
            ['Actual installed area', item.installedSqft == null ? null : `${ui.number.format(item.installedSqft)} sq ft`],
            ['Actual quantity used', item.actualQuantity == null ? null : ui.number.format(item.actualQuantity)]
        ]));
    }

    function render(order) {
        const sections = ui.make('div', null, 'request-detail-grid');
        sections.append(
            ui.card('Customer and agreement', ui.fields([
                ['Customer', order.customerName], ['Email', order.email], ['Phone', order.phone],
                ['Service address', order.serviceAddress], ['Order ID', `#${order.orderId}`], ['Request ID', `#${order.requestId}`],
                ['Accepted quote', `#${order.quoteId} · Version ${order.quoteVersion}`], ['Agreed price', ui.money.format(order.agreedPrice)],
                ['Created', ui.formatDate(order.createdAt, true)], ['Status', ui.badge(order.status)]
            ])),
            ui.card('Installation schedule', ui.fields([
                ['Scheduled start', ui.formatDate(order.scheduledDate)], ['Scheduled end', ui.formatDate(order.scheduledEndDate)],
                ['Actual installation', ui.formatDate(order.actualInstallationDate)], ['Completed', ui.formatDate(order.completionDate)],
                ['Completion notes', order.completionNotes]
            ]))
        );

        const materials = ui.make('section', null, 'request-detail-section');
        materials.append(ui.make('h3', 'Flooring and rooms'));
        if (order.items.length) {
            const planned = order.items.reduce((sum, item) => sum + quoteMath.hundredths(item.plannedSqft, 'Planned area'), 0n);
            const recorded = order.items.filter(item => item.installedSqft != null);
            const installed = recorded.reduce((sum, item) => sum + quoteMath.hundredths(item.installedSqft, 'Installed area'), 0n);
            const total = ui.make('p', `Planned flooring area · ${ui.number.format(quoteMath.decimal(planned))} sq ft`, 'request-room-total');
            materials.append(total);
            if (recorded.length) materials.append(ui.make('p',
                `Actual installed area · ${ui.number.format(quoteMath.decimal(installed))} sq ft`, 'request-room-total'));
            const grid = ui.make('div', null, 'workflow-item-grid');
            grid.append(...order.items.map(roomItem));
            materials.append(grid);
        } else {
            materials.append(ui.make('p', 'The accepted quote has no room-linked flooring items.'));
        }
        const actions = ui.make('div', null, 'workflow-section-bar workflow-order-actions');
        if (['scheduled', 'in_progress'].includes(order.status)) {
            actions.append(ui.action('Edit Schedule', () => openAction('schedule')),
                ui.action('Cancel Order', () => openAction('cancel')));
        }
        if (order.status === 'scheduled') actions.append(ui.action('Start Installation', () => openAction('start'), false));
        if (order.status === 'in_progress') actions.append(ui.action('Complete Installation', () => openAction('complete'), false));
        detailBody.replaceChildren(sections, materials, actions);
    }

    async function openOrder(orderId, feedback) {
        controller?.abort();
        const current = new AbortController();
        controller = current;
        activeOrder = null;
        activeId = orderId;
        byId('order-detail-title').textContent = `Installation Order #${orderId}`;
        ui.notice(byId('order-detail-error'), '');
        ui.notice(byId('order-detail-feedback'), feedback);
        byId('order-loading').hidden = false;
        detailBody.hidden = true;
        if (!detail.open) detail.showModal();
        detail.scrollTop = 0;
        try {
            const order = await ui.request(`${endpoint}/${orderId}`, { signal: current.signal });
            if (current.signal.aborted || !detail.open) return;
            activeOrder = order;
            render(order);
            detailBody.hidden = false;
        } catch (error) {
            if (!current.signal.aborted) ui.notice(byId('order-detail-error'), error.message);
        } finally {
            if (!current.signal.aborted) byId('order-loading').hidden = true;
        }
    }

    function openAction(kind) {
        if (!activeOrder || saving) return;
        mode = kind;
        ui.notice(byId('order-action-error'), '');
        const fields = byId('order-action-fields');
        const order = activeOrder;
        const dates = ui.make('fieldset', null, 'product-form-fields workflow-form-block');
        const dateInput = (label, name, value) => ui.input(label, name, 'date', value, { required: '' });
        const quantity = { min: '0', max: '9999999999.99', step: '0.01', required: '' };
        let title;
        let buttonText;
        if (kind === 'schedule') {
            title = 'Edit Installation Schedule';
            buttonText = 'Save Schedule';
            dates.append(dateInput('Scheduled start', 'scheduledDate', order.scheduledDate),
                dateInput('Scheduled end', 'scheduledEndDate', order.scheduledEndDate));
            fields.replaceChildren(dates);
        } else if (kind === 'start') {
            title = 'Start Installation';
            buttonText = 'Confirm Start';
            dates.append(dateInput('Actual installation date', 'actualInstallationDate', order.actualInstallationDate));
            fields.replaceChildren(ui.make('p', 'Confirm the date work began to mark this order In Progress.'), dates);
        } else if (kind === 'cancel') {
            title = `Cancel Order #${order.orderId}?`;
            buttonText = 'Confirm Cancellation';
            fields.replaceChildren(ui.make('p', 'The order will be marked Canceled and kept with its accepted quote and installation history.'));
        } else {
            title = 'Complete Installation';
            buttonText = 'Confirm Completion';
            dates.append(dateInput('Actual installation date', 'actualInstallationDate', order.actualInstallationDate),
                dateInput('Completion date', 'completionDate', order.completionDate));
            const usage = ui.make('div', null, 'workflow-line-list');
            for (const item of order.items) {
                const itemFields = ui.make('fieldset', null, 'product-form-fields request-detail-card');
                itemFields.append(ui.make('legend', `${item.roomName} · ${item.productName}`),
                    ui.input('Actual installed area (sq ft)', `area-${item.orderItemId}`, 'number', item.installedSqft, quantity),
                    ui.input(`Actual quantity (${item.pricingUnit})`, `quantity-${item.orderItemId}`, 'number', item.actualQuantity, quantity));
                usage.append(itemFields);
            }
            if (!order.items.length) usage.append(ui.make('p', 'This order has no flooring items requiring material measurements.'));
            const notes = ui.input('Completion notes (optional)', 'completionNotes', 'textarea', order.completionNotes, { rows: '3', maxlength: '4000' });
            notes.classList.add('request-explanation');
            fields.replaceChildren(dates, usage, notes);
        }
        byId('order-action-title').textContent = title;
        confirm.textContent = buttonText;
        confirm.classList.toggle('request-danger', kind === 'cancel');
        actionDialog.showModal();
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saving || !activeOrder) return;
        const order = activeOrder;
        const values = Object.fromEntries(new FormData(form));
        let route = 'status';
        let method = 'PATCH';
        let body;
        let feedback;
        if (mode === 'schedule') {
            route = 'schedule';
            body = values;
            feedback = 'Installation schedule saved.';
        } else if (mode === 'start') {
            body = { status: 'in_progress', actualInstallationDate: values.actualInstallationDate };
            feedback = 'Installation marked In Progress.';
        } else if (mode === 'cancel') {
            body = { status: 'canceled' };
            feedback = 'Installation order canceled.';
        } else {
            route = 'completion';
            method = 'POST';
            body = {
                actualInstallationDate: values.actualInstallationDate, completionDate: values.completionDate, completionNotes: values.completionNotes,
                items: order.items.map(({ orderItemId }) => ({
                    orderItemId, installedSqft: values[`area-${orderItemId}`], actualQuantity: values[`quantity-${orderItemId}`]
                }))
            };
            feedback = 'Installation completed and actual material use saved.';
        }
        saving = confirm.disabled = cancel.disabled = true;
        ui.notice(byId('order-action-error'), '');
        try {
            await ui.request(`${endpoint}/${order.orderId}/${route}`, { method, body });
            actionDialog.close();
            catalog.feedback(feedback);
            if (!panel.hidden) {
                catalog.load();
                await openOrder(order.orderId, feedback);
                byId('close-order').focus();
            }
            onChange();
        } catch (error) {
            const notice = byId('order-action-error');
            ui.notice(notice, error.message);
            notice.scrollIntoView({ block: 'nearest' });
        } finally {
            saving = confirm.disabled = cancel.disabled = false;
        }
    });
    cancel.addEventListener('click', () => { if (!saving) actionDialog.close(); });
    actionDialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
    byId('close-order').addEventListener('click', () => detail.close());
    detail.addEventListener('close', () => {
        if (detail.open) return;
        controller?.abort();
        catalog.restoreFocus(activeId);
    });

    return {
        load: catalog.load,
        leave() {
            catalog.stop();
            controller?.abort();
            if (actionDialog.open) actionDialog.close();
            if (detail.open) detail.close();
        }
    };
}

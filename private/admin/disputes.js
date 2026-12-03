'use strict';

function createDisputeWorkspace({ onChange }) {
    const ui = workflowUI;
    const view = billingUI;
    const byId = (id) => document.getElementById(id);
    const panel = byId('disputes-panel');
    const endpoint = '/api/admin/disputes';
    const detail = byId('dispute-detail');
    const content = byId('dispute-detail-content');
    const detailError = byId('dispute-detail-error');
    const loading = byId('dispute-detail-loading');
    const actionDialog = byId('dispute-action');
    const form = byId('dispute-action-form');
    const actionError = byId('dispute-action-error');
    const save = byId('save-dispute-action');
    const modes = {
        reply: { title: 'Send Response', field: 'Message', required: true, feedback: 'Response saved.' },
        clarification: { title: 'Request Clarification', field: 'Question for the customer', required: true, feedback: 'Clarification request saved.' },
        under_review: { title: 'Start Review', field: 'Review note (optional)', required: false, feedback: 'Dispute marked Under Review.' },
        resolved: { title: 'Resolve Dispute', field: 'Resolution note (optional)', required: false, feedback: 'Dispute resolved.' },
        rejected: { title: 'Reject Dispute', field: 'Explanation', required: true, feedback: 'Dispute rejected and explanation saved.' }
    };
    let controller;
    let activeId;
    let selected;
    let mode;
    let saving = false;

    const catalog = ui.catalog({
        panel, endpoint, collection: 'disputes', recordId: 'disputeId', singular: 'dispute', heading: 'Dispute queue',
        searchHint: 'Customer, bill ID, dispute ID, address, or reason',
        stats: { total: 'Total Disputes', open: 'Open Disputes', under_review: 'Under Review', resolved: 'Resolved Disputes', rejected: 'Rejected Disputes' },
        statuses: ['open', 'under_review', 'resolved', 'rejected'],
        headers: ['Dispute ID', 'Bill ID', 'Customer', 'Dispute date', 'Reason', 'Status', 'Last response'],
        render: (item) => [`#${item.billId}`, item.customerName, ui.formatDate(item.disputeDate, true),
            item.reason || 'Not recorded', ui.badge(item.status),
            item.lastResponse ? ui.formatDate(item.lastResponse.createdAt, true) : '—'],
        empty: 'No disputes yet. Customer billing concerns will appear here.',
        onOpen: (item) => openDispute(item.disputeId)
    });

    function timeline(history) {
        if (!history.length) return ui.make('p', 'No communications were recorded for this dispute.');
        const list = ui.make('ol', null, 'billing-timeline-list');
        for (const entry of history) {
            const item = ui.make('li', null, 'request-detail-card');
            const bar = ui.make('div', null, 'workflow-section-bar');
            bar.append(ui.make('strong', `${entry.sender === 'client' ? 'Customer' : 'Anna Johnson'} · ${ui.label(entry.action)}`),
                ui.make('span', ui.formatDate(entry.createdAt, true), 'workflow-meta'));
            item.append(bar, ui.make('p', entry.message, 'workflow-message'));
            list.append(item);
        }
        return list;
    }

    function renderDispute(item) {
        const grid = ui.make('div', null, 'request-detail-grid');
        grid.append(view.customer(item.bill), ui.card('Dispute information', ui.fields([
            ['Dispute', `#${item.disputeId}`], ['Status', ui.badge(item.status)], ['Opened', ui.formatDate(item.disputeDate, true)],
            ['Customer explanation', item.reason || 'No explanation was recorded.']
        ])));
        const bills = ui.make('div', null, 'request-detail-grid request-detail-section');
        bills.append(view.summary(item.bill, 'Original bill'));
        if (item.currentBill.billId !== item.bill.billId) bills.append(view.summary(item.currentBill, 'Current bill'));
        const actions = ui.make('div', null, 'workflow-order-actions workflow-section-bar');
        if (['open', 'under_review'].includes(item.status)) {
            if (item.status === 'open') actions.append(ui.action(modes.under_review.title, () => openAction('under_review')));
            actions.append(ui.action(modes.clarification.title, () => openAction('clarification')),
                ui.action(modes.rejected.title, () => openAction('rejected')),
                ui.action(modes.resolved.title, () => openAction('resolved')),
                ui.action(modes.reply.title, () => openAction('reply'), false));
        }
        content.replaceChildren(grid, bills, view.section('Original itemized charges', view.itemCards(item.bill.items)),
            view.section('Payment history', view.paymentCards(item.currentBill.payments)),
            view.section('Communication history', timeline(item.history)), actions);
    }

    async function openDispute(disputeId, feedback) {
        controller?.abort();
        const active = new AbortController();
        controller = active;
        selected = null;
        activeId = disputeId;
        content.hidden = true;
        loading.hidden = false;
        byId('dispute-detail-title').textContent = `Dispute #${disputeId}`;
        ui.notice(detailError, '');
        ui.notice(byId('dispute-detail-feedback'), feedback);
        if (!detail.open) detail.showModal();
        detail.scrollTop = 0;
        try {
            const data = await ui.request(`${endpoint}/${encodeURIComponent(disputeId)}`, { signal: active.signal });
            if (active.signal.aborted || !detail.open) return;
            selected = data;
            renderDispute(data);
            content.hidden = false;
        } catch (error) {
            if (!active.signal.aborted) ui.notice(detailError, error.message);
        } finally {
            if (!active.signal.aborted) loading.hidden = true;
        }
    }

    function openAction(name) {
        if (!selected || saving) return;
        mode = name;
        const config = modes[name];
        form.reset();
        form.elements.message.required = config.required;
        ui.notice(actionError, '');
        byId('dispute-action-title').textContent = config.title;
        byId('dispute-message-label').textContent = config.field;
        save.textContent = config.title;
        save.classList.toggle('request-danger', name === 'rejected');
        actionDialog.showModal();
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!selected || saving) return;
        const key = selected.disputeId;
        const response = ['reply', 'clarification'].includes(mode);
        const message = form.elements.message.value;
        const config = modes[mode];
        saving = save.disabled = true;
        ui.notice(actionError, '');
        try {
            await ui.request(`${endpoint}/${encodeURIComponent(key)}/${response ? 'responses' : 'status'}`, {
                method: response ? 'POST' : 'PATCH',
                body: response ? { kind: mode, message } : { status: mode, message }
            });
            actionDialog.close();
            catalog.feedback(config.feedback);
            onChange();
            if (!panel.hidden) {
                catalog.load();
                await openDispute(key, config.feedback);
            }
        } catch (error) {
            ui.notice(actionError, error.message);
        } finally {
            saving = save.disabled = false;
        }
    });

    byId('close-dispute-detail').addEventListener('click', () => detail.close());
    byId('cancel-dispute-action').addEventListener('click', () => { if (!saving) actionDialog.close(); });
    actionDialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
    detail.addEventListener('close', () => {
        if (!detail.open) {
            controller?.abort();
            catalog.restoreFocus(activeId);
        }
    });

    return {
        load: catalog.load,
        leave() {
            controller?.abort();
            catalog.stop();
            if (actionDialog.open) actionDialog.close();
            if (detail.open) detail.close();
        }
    };
}

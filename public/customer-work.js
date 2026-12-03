const page = document.body.dataset.page;
const list = document.getElementById('projectList');
const statusMessage = document.getElementById('message');
const endpoint = '/api/customer/' + page;
const openStatuses = ['pending', 'quoted', 'negotiating'];

function add(parent, tag, text, className = '') {
    const element = document.createElement(tag);
    element.textContent = text;
    element.className = className;
    parent.appendChild(element);
    return element;
}

function field(parent, label, value) {
    if (value != null && value !== '') add(parent, 'p', label + ': ' + value);
}

function money(amount) {
    return amount == null ? null : '$' + Number(amount).toFixed(2);
}

function date(value) {
    return value ? value.slice(0, 10) : 'To be determined';
}

function titleStatus(status) {
    return status?.replaceAll('_', ' ') || 'unavailable';
}

async function api(url, options) {
    const response = await fetch(url, options);
    if (response.status === 401) {
        location.href = 'login.html';
        return null;
    }
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status });
    return data;
}

function actionForm(parent, recordId, base, idField, options) {
    const form = add(parent, 'form', '', 'customer-action');
    for (const [name, label, attributes] of options.fields || []) {
        const labelNode = add(form, 'label', label);
        const input = add(labelNode, ['message', 'reason'].includes(name) ? 'textarea' : 'input', '');
        Object.assign(input, { name }, attributes);
    }
    const button = add(form, 'button', options.label, 'btn');
    form.onsubmit = async event => {
        event.preventDefault();
        if (options.confirm && !window.confirm(options.confirm)) return;
        button.disabled = true;
        form.querySelector('.action-error')?.remove();
        const body = Object.fromEntries(new FormData(form));
        if (idField) body[idField] = recordId;
        statusMessage.textContent = '';
        let completed = false;
        try {
            if (options.paymentKey) {
                const pending = JSON.parse(sessionStorage.getItem(options.paymentKey) || 'null');
                if (pending && pending.amount !== body.amount) {
                    throw new Error('Retry the previous payment amount to confirm its result.');
                }
                body.idempotencyKey = pending?.key || crypto.randomUUID();
                sessionStorage.setItem(options.paymentKey, JSON.stringify({ key: body.idempotencyKey, amount: body.amount }));
            }
            const result = await api(options.url || endpoint + '/' + base + '/' + options.action, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            if (options.paymentKey) sessionStorage.removeItem(options.paymentKey);
            completed = true;
            if (!result) return;
            statusMessage.textContent = result.message;
            await load();
        } catch (error) {
            if (options.paymentKey && [400, 404, 409].includes(error.status)) sessionStorage.removeItem(options.paymentKey);
            statusMessage.textContent = error.message;
            add(form, 'p', error.message, 'action-error').setAttribute('role', 'alert');
        } finally {
            button.disabled = completed;
        }
    };
}

function charges(parent, row, total) {
    field(parent, 'Material', money(row.materialCost));
    field(parent, 'Labor', money(row.laborCost));
    field(parent, 'Other charges', money(row.otherCharges));
    field(parent, 'Discount', money(row.discount));
    field(parent, 'Total', money(total));
    field(parent, 'Notes', row.notes);
}

function showQuotes(data) {
    if (!data.projects.length) add(list, 'p', 'You have no project requests yet.');
    for (const project of data.projects) {
        const card = add(list, 'section', '', 'project-card');
        card.id = 'project-' + project.requestId;
        add(card, 'h2', 'Project #' + project.requestId);
        field(card, 'Service address', project.serviceAddress);
        field(card, 'Request status', titleStatus(project.status));
        const open = openStatuses.includes(project.status);
        const quotes = project.quotes;
        if (!quotes.length) add(card, 'p', 'No quotes received yet.');

        for (const quote of quotes) {
            const version = add(card, 'section', '', 'room-card');
            add(version, 'h3', 'Quote version ' + quote.versionNumber + ' · ' + titleStatus(quote.status));
            field(version, 'Quote date', date(quote.quoteDate));
            if (quote.acceptedAt) field(version, 'Accepted', date(quote.acceptedAt));
            field(version, 'Installation start', date(quote.installationDate));
            if (quote.installationEndDate) field(version, 'Installation end', date(quote.installationEndDate));
            charges(version, quote, quote.totalPrice);

            for (const item of quote.items) {
                const label = item.roomName ? item.roomName + ' · ' + item.description : item.description;
                field(version, label, item.quantity + ' ' + (item.pricingUnit || '') + ' · ' + money(item.subtotal));
            }

            if (open && quote.isCurrent && quote.status === 'pending') {
                const actions = add(version, 'div', '', 'customer-actions');
                const quoteAction = options => actionForm(actions, quote.quoteId, project.requestId, 'quote_id', options);
                quoteAction({
                    action: 'accept', label: 'Accept Quote',
                    confirm: 'Accept this quote and create an installation order?'
                });
                quoteAction({
                    action: 'reject', label: 'Decline Quote', confirm: 'Decline this quote and leave the project open for revisions?',
                    fields: [['message', 'Rejection note (optional)', { maxLength: 2000 }]]
                });
                quoteAction({
                    action: 'negotiate', label: 'Send Counterproposal or Note',
                    fields: [
                        ['proposed_price', 'Proposed price (optional)', { type: 'number', min: 0, max: 9999999999.99, step: '0.01' }],
                        ['message', 'Negotiation note', { maxLength: 2000 }]
                    ]
                });
            }
        }

        add(card, 'h3', 'Negotiation History');
        const history = project.negotiations;
        if (!history.length) add(card, 'p', 'No negotiation messages yet.');
        for (const entry of history) {
            const sender = entry.sender === 'anna' ? 'Anna' : 'You';
            const version = entry.versionNumber ? ' · Quote version ' + entry.versionNumber : '';
            field(card, sender + ' · ' + date(entry.createdAt) + version, entry.message);
            field(card, 'Proposed price', money(entry.proposedPrice));
        }

        if (open) actionForm(card, null, project.requestId, null, {
            action: 'cancel', label: 'Cancel Request', confirm: 'Cancel this project request?'
        });
    }
}

function showOrders(data) {
    if (!data.orders.length) add(list, 'p', 'You have no installation orders yet.');
    for (const order of data.orders) {
        const card = add(list, 'section', '', 'project-card');
        add(card, 'h2', 'Order #' + order.order_id + ' · Project #' + order.request_id);
        field(card, 'Accepted quote version', order.version_number);
        field(card, 'Service address', order.service_address);
        field(card, 'Status', titleStatus(order.status));
        field(card, 'Agreed price', money(order.agreed_price));
        field(card, 'Scheduled start', date(order.scheduled_date));
        if (order.scheduled_end_date) field(card, 'Scheduled end', date(order.scheduled_end_date));
        if (order.actual_installation_date) field(card, 'Actual installation date', date(order.actual_installation_date));
        if (order.completion_date) field(card, 'Completed', date(order.completion_date));
        field(card, 'Completion notes', order.completion_notes);
        for (const item of data.items.filter(item => item.order_id === order.order_id)) {
            const room = add(card, 'section', '', 'room-card');
            add(room, 'h3', item.room_name + ' · ' + item.product_name);
            field(room, 'Planned area', item.planned_sqft + ' sq. ft.');
            field(room, 'Estimated material', item.estimated_quantity + ' ' + item.pricing_unit);
            if (item.installed_sqft != null) field(room, 'Installed area', item.installed_sqft + ' sq. ft.');
            if (item.actual_quantity != null) field(room, 'Material used', item.actual_quantity + ' ' + item.pricing_unit);
        }
    }
}

function showBillVersion(card, bill) {
    const version = add(card, 'section', '', 'room-card');
    const heading = 'Bill version ' + bill.versionNumber + (bill.isCurrent ? ' · Current' : '');
    add(version, 'h3', heading + ' · ' + titleStatus(bill.status));
    field(version, 'Bill date', date(bill.billDate));
    if (bill.dueDate) field(version, 'Due date', date(bill.dueDate));
    charges(version, bill, bill.totalAmount);
    for (const item of bill.items) {
        field(version, item.description, item.quantity + ' × ' + money(item.unitPrice) + ' · ' + money(item.subtotal));
    }
    for (const payment of bill.payments.filter(receipt => receipt.billId === bill.billId)) {
        const stamp = payment.paymentDate?.replace('T', ' ') || 'Date unavailable';
        field(version, 'Payment recorded ' + stamp, money(payment.amount));
    }
    return version;
}

function showDispute(card, item) {
    const section = add(card, 'section', '', 'room-card');
    add(section, 'h3', 'Dispute · ' + titleStatus(item.status));
    field(section, 'Reason', item.reason);
    const active = ['open', 'under_review'].includes(item.status);
    const details = add(section, 'details', '');
    add(details, 'summary', 'Dispute history');
    const timeline = add(details, 'div', '');
    details.addEventListener('toggle', async () => {
        if (!details.open || timeline.hasChildNodes()) return;
        try {
            const data = await api('/api/customer/disputes/' + encodeURIComponent(item.disputeId));
            if (!data) return;
            for (const event of data.history) {
                field(timeline, (event.sender === 'anna' ? 'Anna' : 'You') + ' · ' + date(event.createdAt), event.message);
            }
            if (active) actionForm(timeline, null, null, null, {
                url: '/api/customer/disputes/' + encodeURIComponent(item.disputeId) + '/responses',
                label: 'Reply to Anna',
                fields: [['message', 'Reply', { required: true, maxLength: 4000 }]]
            });
        } catch (error) {
            statusMessage.textContent = error.message;
        }
    });
    return active;
}

function showBills(data) {
    if (!data.orders.length) add(list, 'p', 'You have no bills yet.');
    for (const { current: bill, historical } of data.orders) {
        const card = add(list, 'section', '', 'project-card');
        add(card, 'h2', 'Order #' + bill.orderId + ' · Project #' + bill.requestId);
        const current = showBillVersion(card, bill);
        field(current, 'Total paid across versions', money(bill.amountPaid));
        field(current, 'Remaining balance', money(bill.remainingBalance));

        const actions = add(current, 'div', '', 'customer-actions');
        if (Number(bill.remainingBalance) > 0 && ['unpaid', 'disputed'].includes(bill.status)) {
            if (bill.hasVersionPayment) {
                add(actions, 'p', 'This version already has a payment. Anna can issue a revised bill for the remaining balance.');
            } else if (data.cardLastFour) {
                actionForm(actions, null, null, null, {
                    url: '/api/customer/bills/' + bill.billId + '/payments',
                    paymentKey: 'pending-demo-payment-' + bill.billId,
                    label: 'Pay Full Balance •••• ' + data.cardLastFour,
                    confirm: 'Record a simulated payment of ' + money(bill.remainingBalance) + '?',
                    fields: [['amount', '', { type: 'hidden', value: bill.remainingBalance }]]
                });
            } else {
                add(actions, 'p', 'No demo card is registered.');
            }
        }
        let activeDispute = false;
        for (const item of data.disputes.filter(dispute => dispute.orderId === bill.orderId)) {
            if (showDispute(card, item)) activeDispute = true;
        }
        if (!activeDispute && ['unpaid', 'paid'].includes(bill.status)) {
            actionForm(actions, null, null, null, {
                url: '/api/customer/bills/' + bill.billId + '/disputes',
                label: 'Dispute Bill',
                fields: [['reason', 'Dispute explanation', { required: true, maxLength: 4000 }]]
            });
        }
        if (historical.length) {
            const history = add(card, 'details', '');
            add(history, 'summary', 'Previous bill versions');
            for (const previous of historical) showBillVersion(history, previous);
        }
    }
}

async function load() {
    try {
        const data = await api(endpoint);
        if (!data) return;
        list.replaceChildren();
        const render = { quotes: showQuotes, orders: showOrders, bills: showBills };
        render[page](data);
        if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    } catch (error) {
        statusMessage.textContent = error.message;
    }
}

load();

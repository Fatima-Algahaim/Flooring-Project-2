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
    return status.replaceAll('_', ' ');
}

async function api(url, options) {
    const response = await fetch(url, options);
    if (response.status === 401) {
        location.href = 'login.html';
        return null;
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.message);
    return data;
}

function actionForm(parent, recordId, base, idField, options) {
    const form = add(parent, 'form', '', 'customer-action');
    for (const [name, label, attributes] of options.fields || []) {
        const labelNode = add(form, 'label', label);
        const input = add(labelNode, name === 'message' ? 'textarea' : 'input', '');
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
        try {
            const result = await api(endpoint + '/' + base + '/' + options.action, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            if (!result) return;
            statusMessage.textContent = result.message;
            await load();
        } catch (error) {
            statusMessage.textContent = error.message;
            add(form, 'p', error.message, 'action-error').setAttribute('role', 'alert');
        } finally {
            button.disabled = false;
        }
    };
}

function charges(parent, row, total) {
    field(parent, 'Material', money(row.material_cost));
    field(parent, 'Labor', money(row.labor_cost));
    field(parent, 'Other charges', money(row.other_charges));
    field(parent, 'Discount', money(row.discount));
    field(parent, 'Total', money(total));
    field(parent, 'Notes', row.notes);
}

function showQuotes(data) {
    if (!data.projects.length) add(list, 'p', 'You have no project requests yet.');
    for (const project of data.projects) {
        const card = add(list, 'section', '', 'project-card');
        card.id = 'project-' + project.request_id;
        add(card, 'h2', 'Project #' + project.request_id);
        field(card, 'Service address', project.service_address);
        field(card, 'Request status', titleStatus(project.status));
        const open = openStatuses.includes(project.status);
        const quotes = data.quotes.filter(quote => quote.request_id === project.request_id);
        if (!quotes.length) add(card, 'p', 'No quotes received yet.');

        for (const quote of quotes) {
            const version = add(card, 'section', '', 'room-card');
            add(version, 'h3', 'Quote version ' + quote.version_number + ' · ' + titleStatus(quote.status));
            field(version, 'Quote date', date(quote.quote_date));
            if (quote.accepted_at) field(version, 'Accepted', date(quote.accepted_at));
            field(version, 'Installation start', date(quote.installation_date));
            if (quote.installation_end_date) field(version, 'Installation end', date(quote.installation_end_date));
            charges(version, quote, quote.total_price);

            for (const item of data.items.filter(item => item.quote_id === quote.quote_id)) {
                const label = item.room_name ? item.room_name + ' · ' + item.description : item.description;
                field(version, label, item.quantity + ' ' + (item.pricing_unit || '') + ' · ' + money(item.subtotal));
            }

            if (open && quote === quotes[0] && quote.status === 'pending') {
                const actions = add(version, 'div', '', 'customer-actions');
                const quoteAction = options => actionForm(actions, quote.quote_id, project.request_id, 'quote_id', options);
                quoteAction({
                    action: 'accept', label: 'Accept Quote',
                    confirm: 'Accept this quote and create an installation order?'
                });
                quoteAction({
                    action: 'reject', label: 'Reject Quote', confirm: 'Reject this quote?',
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
        const history = data.negotiations.filter(entry => entry.request_id === project.request_id);
        if (!history.length) add(card, 'p', 'No negotiation messages yet.');
        for (const entry of history) {
            const sender = entry.sender === 'anna' ? 'Anna' : 'You';
            const version = entry.version_number ? ' · Quote version ' + entry.version_number : '';
            field(card, sender + ' · ' + date(entry.created_at) + version, entry.message);
            field(card, 'Proposed price', money(entry.proposed_price));
        }

        if (open) actionForm(card, null, project.request_id, null, {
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

function showBills(data) {
    if (!data.bills.length) add(list, 'p', 'You have no bills yet.');
    let card;
    let orderId;
    for (const bill of data.bills) {
        const latest = bill.order_id !== orderId;
        if (latest) {
            orderId = bill.order_id;
            card = add(list, 'section', '', 'project-card');
            add(card, 'h2', 'Order #' + orderId + ' · Project #' + bill.request_id);
        }
        const version = add(card, 'section', '', 'room-card');
        add(version, 'h3', 'Bill version ' + bill.version_number + ' · ' + titleStatus(bill.status));
        field(version, 'Bill date', date(bill.bill_date));
        charges(version, bill, bill.total_amount);
        for (const item of data.items.filter(item => item.bill_id === bill.bill_id)) {
            field(version, item.description, item.quantity + ' × ' + money(item.unit_price) + ' · ' + money(item.subtotal));
        }
        if (bill.payment_date) field(version, 'Payment recorded ' + date(bill.payment_date), money(bill.paid_amount));
        for (const response of data.responses.filter(entry => entry.bill_id === bill.bill_id)) {
            const sender = response.sender === 'anna' ? 'Anna' : 'You';
            field(version, sender + ' · ' + date(response.created_at), response.message);
        }

        const alreadyPaid = data.bills.some(other => other.order_id === orderId && other.payment_date);
        if (!latest || bill.status !== 'unpaid' || alreadyPaid) continue;
        const actions = add(version, 'div', '', 'customer-actions');
        if (data.cardLastFour) {
            actionForm(actions, bill.bill_id, orderId, 'bill_id', {
                action: 'pay', label: 'Pay With Demo Card •••• ' + data.cardLastFour,
                confirm: 'Record a simulated payment of ' + money(bill.total_amount) + '?'
            });
        } else {
            add(actions, 'p', 'No demo card is registered.');
        }
        actionForm(actions, bill.bill_id, orderId, 'bill_id', {
            action: 'dispute', label: 'Dispute Bill',
            fields: [['message', 'Dispute explanation', { required: true, maxLength: 2000 }]]
        });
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

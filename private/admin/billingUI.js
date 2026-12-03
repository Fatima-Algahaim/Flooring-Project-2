'use strict';

const billingUI = (() => {
    const ui = workflowUI;

    function status(bill) {
        const stack = ui.make('div', null, 'billing-statuses');
        stack.append(ui.badge(bill.status));
        if (bill.partiallyPaid && bill.isCurrent) {
            const partial = ui.make('span', 'Partially Paid', 'status');
            partial.dataset.status = 'partial';
            stack.append(partial);
        }
        return stack;
    }

    function customer(data) {
        return ui.card('Customer and installation', ui.fields([
            ['Customer', data.customerName], ['Email', data.email], ['Phone', data.phone],
            ['Service address', data.serviceAddress], ['Order', `#${data.orderId}`],
            ['Accepted quote', `#${data.quoteId}`], ['Completed', ui.formatDate(data.completionDate)],
            ['Agreed price', ui.money.format(data.agreedPrice)]
        ]));
    }

    function totals(data) {
        const subtotal = quoteMath.decimal(['materialCost', 'laborCost', 'otherCharges'].reduce((sum, key) =>
            sum + quoteMath.hundredths(data[key] ?? '0', 'Charge'), 0n));
        return ui.fields([
            ['Materials', ui.money.format(data.materialCost)], ['Labor', ui.money.format(data.laborCost)],
            ['Additional charges', ui.money.format(data.otherCharges)], ['Subtotal', ui.money.format(subtotal)],
            ['Discount', ui.money.format(data.discount)], ['Final amount', ui.money.format(data.totalAmount)]
        ]);
    }

    function summary(bill, title = 'Bill summary') {
        return ui.card(title, ui.fields([
            ['Bill', `#${bill.billId} · Version ${bill.versionNumber}`], ['Version', bill.isCurrent ? 'Current bill' : 'Historical version'],
            ['Issued', ui.formatDate(bill.billDate, true)], ['Due date', ui.formatDate(bill.dueDate)],
            ['Status', status(bill)], ['Amount paid', ui.money.format(bill.amountPaid)],
            ['Remaining balance', ui.money.format(bill.remainingBalance)],
            ...(bill.isCurrent && bill.hasVersionPayment && Number(bill.remainingBalance) > 0 ?
                [['Payment status', 'Issue a new version to collect the remaining balance.']] : []), ['Notes', bill.notes]
        ]), totals(bill));
    }

    function itemCards(items) {
        if (!items.length) return ui.make('p', 'No itemized charges are available.');
        const grid = ui.make('div', null, 'workflow-item-grid');
        for (const item of items) {
            grid.append(ui.card(item.description, ui.fields([
                ['Charge type', item.type ? billMath.types[item.type] : 'Unclassified'],
                ['Quantity', ui.number.format(item.quantity)], ['Unit price', ui.money.format(item.unitPrice)],
                ['Line amount', ui.money.format(item.subtotal)]
            ])));
        }
        return grid;
    }

    function paymentCards(payments) {
        if (!payments.length) return ui.make('p', 'No payments have been recorded.');
        const grid = ui.make('div', null, 'workflow-item-grid');
        for (const payment of payments) {
            grid.append(ui.card(ui.money.format(payment.amount), ui.fields([
                ['Payment date and time', ui.formatDate(payment.paymentDate, true)], ['Method', payment.paymentMethod],
                ['Applied to', `Bill #${payment.billId} · Version ${payment.billVersion}`]
            ])));
        }
        return grid;
    }

    function section(title, ...children) {
        const section = ui.make('section', null, 'request-detail-section');
        section.append(ui.make('h3', title), ...children);
        return section;
    }

    return { status, customer, totals, summary, itemCards, paymentCards, section };
})();

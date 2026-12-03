const columns = {
    1: [['Customer', 'customer'], ['Completed projects', 'completed_projects'], ['Total paid', 'total_paid', 'money']],
    2: [['Customer', 'customer'], ['Requests', 'request_count']],
    3: [['Customer', 'customer'], ['Project #', 'request_id'], ['Acceptance date', 'acceptance_date'],
        ['Quoted amount', 'quoted_amount', 'money'], ['Scheduled installation', 'scheduled_date']],
    4: [['Customer', 'customer'], ['Registration date', 'registration_date']],
    5: [['Customer', 'customer'], ['Order #', 'order_id'], ['Installed sq. ft.', 'installed_sqft'],
        ['Completion date', 'completion_date'], ['Project price', 'project_price', 'money']],
    6: [['Product', 'product_name'], ['Category', 'category'], ['Material', 'material'], ['Installed sq. ft.', 'installed_sqft', 'number']],
    7: [['Customer', 'customer'], ['Order #', 'order_id'], ['Product', 'product_name'], ['Room', 'room_name'],
        ['Unit', 'pricing_unit'], ['Estimated quantity', 'estimated_quantity', 'number'], ['Actual quantity', 'actual_quantity', 'number'],
        ['Over estimate', 'percentage_difference', 'percent'], ['Additional material cost', 'additional_material_cost', 'money']],
    8: [['Customer', 'customer'], ['Current bill #', 'bill_id'], ['First bill date', 'bill_date'],
        ['Amount due', 'amount_due', 'money'], ['Days outstanding', 'days_outstanding', 'number']],
    9: [['Customer', 'customer'], ['Overdue bills', 'overdue_bills', 'number']],
    10: [['Customer', 'customer'], ['Bills', 'bill_count', 'number'], ['Total paid', 'total_paid', 'money'],
        ['Average payment time (hours)', 'average_payment_hours', 'number']]
};

const form = document.getElementById('reportForm');
const report = document.getElementById('report');
const month = document.getElementById('month');
const year = document.getElementById('year');
const message = document.getElementById('message');
const results = document.getElementById('results');
const button = form.querySelector('button');
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const numeric = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const formatters = { money: (value) => currency.format(value), number: (value) => numeric.format(value),
    percent: (value) => numeric.format(value) + '%' };
const today = new Date();

year.value = today.getFullYear();
month.value = today.getMonth() + 1;
report.onchange = () => {
    const isSales = report.value === '3';
    document.getElementById('salePeriod').hidden = !isSales;
    year.disabled = !isSales;
    results.replaceChildren();
    message.textContent = '';
};

function renderTable(number, data) {
    const table = document.createElement('table');
    const caption = table.createCaption();
    caption.textContent = report.selectedOptions[0].textContent;
    const header = table.createTHead().insertRow();
    for (const [name] of columns[number]) {
        const cell = document.createElement('th');
        cell.scope = 'col';
        cell.textContent = name;
        header.appendChild(cell);
    }
    const body = table.createTBody();
    for (const row of data) {
        const tr = body.insertRow();
        for (const [, key, format] of columns[number]) {
            const value = row[key];
            tr.insertCell().textContent = value == null ? '—' : (formatters[format]?.(value) ?? value);
        }
    }
    results.replaceChildren(table);
}

async function runReport() {
    const number = report.value;
    const params = number === '3' ? '?' + new URLSearchParams({ month: month.value, year: year.value }) : '';
    button.disabled = true;
    results.replaceChildren();
    message.textContent = 'Loading report…';
    try {
        const response = await fetch('/api/reports/' + number + params);
        const data = await response.json();
        if (number !== report.value) return;
        if (response.status === 403) {
            location.assign('/anna-login.html');
            return;
        }
        if (!response.ok) throw new Error(data.message);
        renderTable(number, data);
        message.textContent = data.length ? '' : 'No matching records.';
    } catch (error) {
        if (number === report.value) message.textContent = error.message;
    } finally {
        button.disabled = false;
    }
}

form.onsubmit = event => {
    event.preventDefault();
    runReport();
};

runReport();

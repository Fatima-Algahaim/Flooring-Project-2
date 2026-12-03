const columns = {
    1: [['Customer', 'customer'], ['Completed projects', 'completed_projects'], ['Total paid', 'total_paid', 'money']],
    2: [['Customer', 'customer'], ['Requests', 'request_count']],
    3: [['Customer', 'customer'], ['Project #', 'request_id'], ['Acceptance date', 'acceptance_date'],
        ['Quoted amount', 'quoted_amount', 'money'], ['Scheduled installation', 'scheduled_date']],
    4: [['Customer', 'customer'], ['Registration date', 'registration_date']],
    5: [['Customer', 'customer'], ['Order #', 'order_id'], ['Installed sq. ft.', 'installed_sqft'],
        ['Completion date', 'completion_date'], ['Project price', 'project_price', 'money']]
};

const form = document.getElementById('reportForm');
const report = document.getElementById('report');
const month = document.getElementById('month');
const year = document.getElementById('year');
const access = document.getElementById('access');
const accessKey = document.getElementById('accessKey');
const message = document.getElementById('message');
const results = document.getElementById('results');
const button = form.querySelector('button');
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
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
            tr.insertCell().textContent = value == null ? '—' :
                format === 'money' ? currency.format(value) : value;
        }
    }
    results.replaceChildren(table);
}

async function runReport() {
    const number = report.value;
    const params = number === '3' ? '?' + new URLSearchParams({ month: month.value, year: year.value }) : '';
    const headers = {};
    if (accessKey.value) headers.Authorization = 'Bearer ' + accessKey.value;
    button.disabled = true;
    results.replaceChildren();
    message.textContent = 'Loading report…';
    try {
        const response = await fetch('/api/reports/' + number + params, { headers });
        const data = await response.json();
        if (number !== report.value) return;
        if (response.status === 403) access.hidden = false;
        if (!response.ok) throw new Error(data.message);
        renderTable(number, data);
        message.textContent = data.length ? '' : 'No matching records.';
    } catch (error) {
        message.textContent = error.message;
    } finally {
        button.disabled = false;
    }
}

form.onsubmit = event => {
    event.preventDefault();
    runReport();
};

runReport();

'use strict';

const workflowUI = (() => {
    const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
    const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
    const dates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
    const times = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
    const label = (value) => value ? value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()) : 'Not set';

    function make(tag, text, className) {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function notice(element, text) {
        element.textContent = text || '';
        element.hidden = !text;
    }

    function badge(value) {
        const node = make('span', label(value), 'status');
        node.dataset.status = value || '';
        return node;
    }

    function formatDate(value, withTime = false) {
        if (!value) return '—';
        const timestamp = new Date(value + (withTime ? 'Z' : 'T00:00:00Z'));
        return Number.isNaN(timestamp.getTime()) ? '—' : (withTime ? times : dates).format(timestamp);
    }

    function fields(values) {
        const list = make('dl', null, 'request-fields');
        for (const [name, value] of values) {
            const data = make('dd');
            data.append(value ?? '—');
            list.append(make('dt', name), data);
        }
        return list;
    }

    function action(text, onClick, secondary = true) {
        const button = make('button', text, secondary ? 'button button-secondary' : 'button');
        button.type = 'button';
        button.addEventListener('click', onClick);
        return button;
    }

    function card(title, ...children) {
        const section = make('section', null, 'request-detail-card');
        section.append(make('h3', title), ...children);
        return section;
    }

    function input(labelText, name, type, value = '', attributes = {}) {
        const labelNode = make('label', labelText, 'product-field');
        const field = make(type === 'textarea' ? 'textarea' : 'input');
        field.name = name;
        if (type !== 'textarea') field.type = type;
        field.value = value ?? '';
        for (const [key, setting] of Object.entries(attributes)) field.setAttribute(key, setting);
        labelNode.append(field);
        return labelNode;
    }

    async function request(url, options = {}) {
        const opts = options.body == null ? options : {
            ...options, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body)
        };
        let response;
        try {
            response = await fetch(url, opts);
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            throw new Error('Could not reach the server. Try again.');
        }
        const data = await response.json().catch(() => null);
        if (!response.ok || data == null) {
            const error = new Error(data?.message || 'The request could not be completed.');
            error.status = response.status;
            throw error;
        }
        return data;
    }

    function catalog({ panel, endpoint, collection, heading, searchHint, stats, statuses, headers, render, onOpen,
        recordId = collection === 'quotes' ? 'quoteId' : 'orderId', singular = collection.slice(0, -1), empty, toolbar }) {
        const template = document.getElementById('workflow-catalog');
        panel.prepend(template.content.cloneNode(true));
        const find = (selector) => panel.querySelector(selector);
        const table = find('table');
        const tableFrame = find('.table-scroll');
        const scrollHint = find('.workflow-scroll-hint');
        const results = find('tbody');
        const form = find('.workflow-filters');
        const search = form.elements.search;
        const filter = form.elements.status;
        const message = find('.workflow-results');
        const error = find('.workflow-error');
        const feedback = find('.workflow-feedback');
        const paging = find('.workflow-pages');
        const previous = find('[data-page="previous"]');
        const next = find('[data-page="next"]');
        const metrics = new Map();
        let controller;
        let timer;
        let page = 1;

        find('.workflow-catalog-title').textContent = heading;
        if (toolbar) find('.requests-header').append(toolbar);
        find('.request-intro').textContent = panel.dataset.intro;
        tableFrame.setAttribute('aria-label', heading);
        const observer = new ResizeObserver(() => { scrollHint.hidden = tableFrame.scrollWidth <= tableFrame.clientWidth; });
        observer.observe(tableFrame);
        observer.observe(table);
        search.placeholder = searchHint;
        filter.append(...statuses.map((status) => new Option(label(status), status)));
        for (const [key, title] of Object.entries(stats)) {
            const entry = make('div', null, 'stat-card');
            const count = make('dd', '—', 'stat-value');
            entry.append(make('dt', title), count);
            find('.workflow-stats').append(entry);
            metrics.set(key, count);
        }
        const header = table.tHead.insertRow();
        for (const title of [...headers, 'Actions']) {
            const cell = make('th', title);
            cell.scope = 'col';
            header.append(cell);
        }

        async function load() {
            clearTimeout(timer);
            controller?.abort();
            const active = new AbortController();
            controller = active;
            error.hidden = true;
            table.setAttribute('aria-busy', 'true');
            previous.disabled = next.disabled = true;
            message.textContent = 'Loading…';
            const query = new URLSearchParams({ search: search.value.trim(), status: filter.value, page });
            try {
                const data = await request(`${endpoint}?${query}`, { signal: active.signal });
                if (active.signal.aborted) return;
                const pages = Math.max(1, Math.ceil(data.matched / data.pageSize));
                if (page > pages) {
                    page = pages;
                    return load();
                }
                for (const [key, count] of metrics) {
                    count.textContent = (count.dataset.currency ? money : number).format(data.counts[key]);
                }
                results.replaceChildren(...data[collection].map((entry) => {
                    const row = make('tr');
                    const first = make('th', `#${entry[recordId]}`);
                    first.scope = 'row';
                    row.append(first);
                    for (const value of render(entry)) row.insertCell().append(value ?? '—');
                    const view = action('View Details', () => onOpen(entry));
                    view.dataset.entryId = entry[recordId];
                    view.setAttribute('aria-label', `View ${singular} #${entry[recordId]}`);
                    row.insertCell().append(view);
                    return row;
                }));
                if (data.matched > 1) {
                    const start = (page - 1) * data.pageSize + 1;
                    message.textContent = `${number.format(start)}–${number.format(start + data[collection].length - 1)} of ${number.format(data.matched)} ${collection}`;
                } else {
                    message.textContent = data.matched ? `1 ${singular}`
                        : data.counts.total ? 'No results match these filters.'
                            : empty || (collection === 'quotes' ? 'No quotes yet. Open a pending project request to create a quote.'
                                : 'No installation orders yet. Orders appear when customers accept their quotes.');
                }
                paging.hidden = pages === 1;
                previous.disabled = page <= 1;
                next.disabled = page >= pages;
            } catch (failure) {
                if (active.signal.aborted) return;
                paging.hidden = true;
                results.replaceChildren();
                message.textContent = 'Results are unavailable.';
                notice(find('.workflow-error-message'), failure.message);
                error.hidden = false;
            } finally {
                if (!active.signal.aborted) table.setAttribute('aria-busy', 'false');
            }
        }

        function reset(event) {
            event?.preventDefault();
            page = 1;
            load();
        }

        form.addEventListener('submit', reset);
        filter.addEventListener('change', reset);
        search.addEventListener('input', () => {
            clearTimeout(timer);
            controller?.abort();
            page = 1;
            timer = setTimeout(load, 200);
        });
        previous.addEventListener('click', () => { page -= 1; load(); });
        next.addEventListener('click', () => { page += 1; load(); });
        find('.workflow-retry').addEventListener('click', () => { search.focus(); load(); });
        return {
            load,
            stop() {
                clearTimeout(timer);
                controller?.abort();
            },
            feedback(text) { notice(feedback, text); },
            restoreFocus(key) {
                if (!panel.hidden) (results.querySelector(`[data-entry-id="${CSS.escape(String(key))}"]`) || search).focus();
            }
        };
    }

    return { money, number, label, make, notice, badge, formatDate, fields, action, card, input, request, catalog };
})();

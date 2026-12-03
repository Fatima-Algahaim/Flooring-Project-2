'use strict';

function createProjectRequests({ countFormat, usdFormat, dateFormat, onChange, onQuotes }) {
    const endpoint = '/api/admin/requests';
    const byId = (id) => document.getElementById(id);
    const panel = byId('project-requests-panel');
    const search = byId('request-search');
    const statusFilter = byId('request-filter-status');
    const rows = byId('request-list-rows');
    const table = rows.closest('table');
    const listMessage = byId('request-list-message');
    const listError = byId('request-list-error');
    const listFeedback = byId('request-feedback');
    const pagination = byId('request-pages');
    const previous = byId('previous-request-page');
    const next = byId('next-request-page');

    const detail = byId('request-detail');
    const detailHeading = byId('request-detail-heading');
    const detailLoading = byId('request-detail-loading');
    const detailError = byId('request-detail-error');
    const detailBody = byId('request-detail-body');
    const detailFeedback = byId('request-detail-feedback');
    const rejectButton = byId('reject-request');
    const quotesButton = byId('open-request-quotes');

    const rejection = byId('rejection-dialog');
    const rejectionForm = byId('rejection-form');
    const explanationField = rejectionForm.elements.explanation;
    const rejectionError = byId('rejection-error');
    const confirmRejection = byId('confirm-rejection');
    const cancelRejection = byId('cancel-rejection');

    const preview = byId('request-photo-preview');
    const previewImage = byId('request-enlarged-photo');
    const previewError = byId('request-preview-error');

    let page = 1;
    let searchTimer;
    let listController;
    let detailController;
    let detailId;
    let currentRequest;
    let rejecting = false;

    async function request(url, options) {
        const response = await fetch(url, options);
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) {
            const error = new Error(data?.message || 'Could not load the request information. Try again.');
            error.status = response.status;
            error.requestStatus = data?.status;
            throw error;
        }
        return data;
    }

    function setNotice(notice, text) {
        notice.textContent = text;
        notice.hidden = !text;
    }

    function formatDate(value) {
        const date = new Date(`${value}T00:00:00Z`);
        return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
    }

    function statusBadge(status) {
        const badge = document.createElement('span');
        badge.className = 'status';
        badge.dataset.status = status || '';
        badge.textContent = status ? status[0].toUpperCase() + status.slice(1) : 'Not set';
        return badge;
    }

    function requestRow(item) {
        const row = document.createElement('tr');
        const id = document.createElement('th');
        id.scope = 'row';
        id.textContent = `#${item.requestId}`;
        row.append(id);

        const preferredDate = item.preferredStartDate || item.preferredEndDate;
        for (const value of [item.customerName, item.serviceAddress, countFormat.format(item.roomCount),
            countFormat.format(item.totalSquareFootage), usdFormat.format(item.budget), formatDate(preferredDate),
            formatDate(item.submissionDate), statusBadge(item.status)]) {
            row.insertCell().append(value);
        }

        const view = document.createElement('button');
        view.type = 'button';
        view.className = 'button button-secondary';
        view.textContent = 'View Details';
        view.dataset.requestId = item.requestId;
        view.setAttribute('aria-label', `View details for request #${item.requestId}`);
        view.addEventListener('click', () => {
            detailId = item.requestId;
            detailHeading.textContent = `Request #${detailId}`;
            setNotice(detailFeedback, '');
            detail.showModal();
            loadDetails();
        });
        row.insertCell().append(view);
        return row;
    }

    async function load() {
        clearTimeout(searchTimer);
        listController?.abort();
        const controller = new AbortController();
        listController = controller;
        const query = new URLSearchParams({ search: search.value.trim(), status: statusFilter.value, page });
        listError.hidden = true;
        table.setAttribute('aria-busy', 'true');
        listMessage.textContent = 'Loading project requests…';
        previous.disabled = next.disabled = true;

        try {
            const result = await request(`${endpoint}?${query}`, { signal: controller.signal });
            if (controller.signal.aborted) return;
            const lastPage = Math.max(1, Math.ceil(result.matched / result.pageSize));
            if (page > lastPage) {
                page = lastPage;
                return load();
            }
            for (const key of ['total', 'pending', 'quoted', 'accepted', 'closed']) {
                byId(`request-${key}`).textContent = countFormat.format(result.counts[key]);
            }
            rows.replaceChildren(...result.requests.map(requestRow));
            if (result.matched === 1) {
                listMessage.textContent = '1 request';
            } else if (result.matched) {
                const first = (page - 1) * result.pageSize + 1;
                const last = first + result.requests.length - 1;
                listMessage.textContent = `${countFormat.format(first)}–${countFormat.format(last)} of ${countFormat.format(result.matched)} requests`;
            } else {
                listMessage.textContent = result.counts.total
                    ? 'No requests match these filters.'
                    : 'No project requests yet. Customer submissions will appear here.';
            }
            pagination.hidden = lastPage === 1;
            previous.disabled = page <= 1;
            next.disabled = page >= lastPage;
        } catch (error) {
            if (controller.signal.aborted) return;
            rows.replaceChildren();
            pagination.hidden = true;
            listMessage.textContent = 'Request results are unavailable.';
            byId('request-list-error-message').textContent = error.status ? error.message : 'Could not reach the project requests. Try again.';
            listError.hidden = false;
        } finally {
            if (!controller.signal.aborted) table.setAttribute('aria-busy', 'false');
        }
    }

    function fillFields(list, entries) {
        const fields = document.createDocumentFragment();
        for (const [label, value] of entries) {
            const term = document.createElement('dt');
            term.textContent = label;
            const description = document.createElement('dd');
            description.append(value ?? '—');
            fields.append(term, description);
        }
        list.replaceChildren(fields);
    }

    function renderProject(item) {
        fillFields(byId('request-project-fields'), [
            ['Request ID', `#${item.requestId}`], ['Submitted', formatDate(item.submissionDate)],
            ['Service address', item.serviceAddress], ['Preferred start', formatDate(item.preferredStartDate)],
            ['Preferred end', formatDate(item.preferredEndDate)], ['Proposed budget', usdFormat.format(item.budget)],
            ['Customer notes', item.notes || 'No notes provided.'], ['Status', statusBadge(item.status)]
        ]);
        rejectButton.hidden = item.status !== 'pending';
        quotesButton.textContent = item.status === 'pending' ? 'Create Quote' : 'Quotes & Negotiations';
    }

    function roomCard(room) {
        const card = document.createElement('article');
        card.className = 'request-detail-card';
        const heading = document.createElement('h4');
        heading.textContent = room.roomName;
        const fields = document.createElement('dl');
        fields.className = 'request-fields';
        const product = room.product;
        const productName = product ? `${product.productName}${product.active ? '' : ' (Inactive)'}` : 'Unavailable';
        fillFields(fields, [
            ['Length', room.length === null ? null : countFormat.format(room.length)],
            ['Width', room.width === null ? null : countFormat.format(room.width)],
            ['Square footage', `${countFormat.format(room.squareFootage)} sq ft`],
            ['Flooring product', productName], ['Category', product?.category], ['Brand', product?.brand],
            ['Current flooring', room.currentFlooring],
            ['Removal required', room.removalRequired === null ? 'Not specified' : room.removalRequired ? 'Yes' : 'No'],
            ['Installation pattern', room.installationPattern]
        ]);
        card.append(heading, fields);
        return card;
    }

    function photoCard(photo) {
        const figure = document.createElement('figure');
        figure.className = 'request-photo-card';
        const caption = document.createElement('figcaption');
        caption.textContent = `Photo ${photo.photoNumber}`;
        const unavailable = document.createElement('p');
        unavailable.textContent = 'Photo preview is unavailable.';
        unavailable.hidden = Boolean(photo.url);
        figure.append(caption, unavailable);

        if (photo.url) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'button button-secondary request-photo-button';
            button.setAttribute('aria-label', `Enlarge photo ${photo.photoNumber}`);
            const image = document.createElement('img');
            image.alt = '';
            image.addEventListener('error', () => {
                button.hidden = true;
                unavailable.hidden = false;
            }, { once: true });
            image.src = photo.url;
            const label = document.createElement('span');
            label.textContent = 'Enlarge photo';
            button.append(image, label);
            button.addEventListener('click', () => {
                byId('request-photo-heading').textContent = `Photo ${photo.photoNumber}`;
                previewImage.alt = `Customer project photo ${photo.photoNumber}`;
                previewImage.hidden = previewError.hidden = true;
                previewImage.removeAttribute('src');
                previewImage.src = photo.url;
                preview.showModal();
            });
            figure.append(button);
        }

        const uploaded = document.createElement('p');
        uploaded.textContent = `Uploaded ${formatDate(photo.uploadedDate)}`;
        figure.append(uploaded);
        return figure;
    }

    function entriesOrEmpty(items, render, emptyMessage) {
        if (items.length) return items.map(render);
        const empty = document.createElement('p');
        empty.textContent = emptyMessage;
        return [empty];
    }

    async function loadDetails() {
        detailController?.abort();
        const controller = new AbortController();
        detailController = controller;
        currentRequest = null;
        detailBody.hidden = detailError.hidden = true;
        detailLoading.hidden = false;
        detail.scrollTop = 0;
        const url = `${endpoint}/${detailId}`;
        const options = { signal: controller.signal };

        try {
            const [item, roomData, photoData] = await Promise.all([
                request(url, options), request(`${url}/rooms`, options), request(`${url}/photos`, options)
            ]);
            if (controller.signal.aborted || !detail.open) return;
            currentRequest = item;
            fillFields(byId('request-customer-fields'), [
                ['Name', `${item.customer.firstName} ${item.customer.lastName}`], ['Email', item.customer.email],
                ['Phone', item.customer.phone], ['Service address', item.serviceAddress]
            ]);
            renderProject(item);
            byId('request-area-total').textContent = `Total project area · ${countFormat.format(roomData.totalSquareFootage)} sq ft`;
            byId('request-room-cards').replaceChildren(...entriesOrEmpty(roomData.rooms, roomCard, 'No rooms were added to this request.'));
            byId('request-photos').replaceChildren(...entriesOrEmpty(photoData.photos, photoCard, 'No photos were uploaded for this request.'));
            detailBody.hidden = false;
        } catch (error) {
            if (controller.signal.aborted || !detail.open) return;
            byId('request-detail-error-message').textContent = error.status ? error.message : 'Could not reach the request details. Try again.';
            detailError.hidden = false;
        } finally {
            if (!controller.signal.aborted) detailLoading.hidden = true;
        }
    }

    rejectButton.addEventListener('click', () => {
        if (currentRequest?.status !== 'pending' || rejecting) return;
        rejectionForm.reset();
        setNotice(rejectionError, '');
        confirmRejection.disabled = false;
        byId('rejection-heading').textContent = `Reject request #${currentRequest.requestId}?`;
        rejection.showModal();
    });
    quotesButton.addEventListener('click', () => {
        if (currentRequest) onQuotes(currentRequest.requestId, currentRequest.status === 'pending');
    });

    rejectionForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (rejecting || currentRequest?.status !== 'pending') return;
        const explanation = explanationField.value.trim();
        if (!explanation) {
            setNotice(rejectionError, 'Enter a rejection explanation before confirming.');
            explanationField.focus();
            return;
        }

        const item = currentRequest;
        setNotice(rejectionError, '');
        rejecting = confirmRejection.disabled = cancelRejection.disabled = explanationField.disabled = true;
        try {
            const result = await request(`${endpoint}/${item.requestId}/rejection`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ explanation })
            });
            item.status = result.status;
            if (currentRequest === item && detail.open) {
                rejection.close();
                renderProject(item);
                setNotice(detailFeedback, 'Request rejected and explanation saved.');
                byId('close-request-detail').focus();
            }
            setNotice(listFeedback, `Request #${item.requestId} was rejected.`);
            onChange();
            if (!panel.hidden) load();
        } catch (error) {
            if (rejection.open) {
                setNotice(rejectionError, error.status ? error.message : 'Could not submit the rejection. Try again.');
            }
            if (error.status === 409 && currentRequest === item) {
                item.status = error.requestStatus;
                renderProject(item);
                if (!panel.hidden) load();
            }
        } finally {
            rejecting = cancelRejection.disabled = explanationField.disabled = false;
            confirmRejection.disabled = currentRequest?.status !== 'pending';
        }
    });

    byId('request-filters').addEventListener('submit', (event) => {
        event.preventDefault();
        page = 1;
        load();
    });
    search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        listController?.abort();
        page = 1;
        searchTimer = setTimeout(load, 200);
    });
    statusFilter.addEventListener('change', () => {
        page = 1;
        load();
    });
    previous.addEventListener('click', () => { page -= 1; load(); });
    next.addEventListener('click', () => { page += 1; load(); });
    byId('retry-requests').addEventListener('click', () => { search.focus(); load(); });
    byId('retry-request-detail').addEventListener('click', () => {
        byId('close-request-detail').focus();
        loadDetails();
    });

    byId('close-request-detail').addEventListener('click', () => detail.close());
    detail.addEventListener('close', () => {
        if (detail.open) return;
        detailController?.abort();
        if (!panel.hidden) (rows.querySelector(`[data-request-id="${detailId}"]`) || search).focus();
    });
    cancelRejection.addEventListener('click', () => rejection.close());
    rejection.addEventListener('cancel', (event) => {
        if (rejecting) event.preventDefault();
    });
    previewImage.addEventListener('load', () => { previewImage.hidden = false; });
    previewImage.addEventListener('error', () => { previewError.hidden = false; });
    byId('close-request-photo').addEventListener('click', () => preview.close());

    return {
        load,
        leave() {
            clearTimeout(searchTimer);
            listController?.abort();
            detailController?.abort();
            for (const dialog of [preview, rejection, detail]) {
                if (dialog.open) dialog.close();
            }
        }
    };
}

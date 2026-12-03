'use strict';

function createProductCatalog({ countFormat, usdFormat, onChange }) {
    const endpoint = '/api/admin/products';
    const unitLabels = new Map([['sqft', 'Square foot'], ['box', 'Box'], ['piece', 'Piece']]);
    const panel = document.getElementById('products-panel');
    const rows = document.getElementById('product-rows');
    const table = rows.closest('table');
    const filters = document.getElementById('product-filters');
    const search = document.getElementById('product-search');
    const category = document.getElementById('product-category');
    const status = document.getElementById('product-status');
    const message = document.getElementById('products-message');
    const feedback = document.getElementById('product-feedback');
    const errorNotice = document.getElementById('products-error');
    const errorMessage = document.getElementById('products-error-message');
    const addButton = document.getElementById('add-product');

    const editor = document.getElementById('product-editor');
    const form = document.getElementById('product-form');
    const editorFields = document.getElementById('product-form-fields');
    const editorHeading = document.getElementById('product-editor-heading');
    const editorLoading = document.getElementById('product-editor-loading');
    const editorError = document.getElementById('product-form-error');
    const saveButton = document.getElementById('save-product');
    const categorySuggestions = document.getElementById('product-categories');

    const statusDialog = document.getElementById('product-status-dialog');
    const statusHeading = document.getElementById('product-status-heading');
    const statusDetails = document.getElementById('product-status-details');
    const statusError = document.getElementById('product-status-error');
    const confirmButton = document.getElementById('confirm-product-status');

    let searchTimer;
    let catalogRequest;
    let detailRequest;
    let editingId;
    let statusProduct;
    let saving = false;

    async function request(url, options = {}) {
        const response = await fetch(url, options);
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) {
            const error = new Error(data?.message || 'The product request failed. Try again.');
            error.fields = data?.errors;
            throw error;
        }
        return data;
    }

    function setNotice(notice, text) {
        notice.textContent = text;
        notice.hidden = !text;
    }

    function productRow(product) {
        const row = document.createElement('tr');
        const name = document.createElement('th');
        name.scope = 'row';
        name.textContent = product.productName;
        row.append(name);

        const coverage = product.coveragePerBox == null ? '—' : `${countFormat.format(product.coveragePerBox)} sq ft`;
        for (const value of [product.category, product.brand, product.material, product.color,
            usdFormat.format(product.unitPrice), unitLabels.get(product.pricingUnit) || product.pricingUnit, coverage]) {
            row.insertCell().textContent = value || '—';
        }

        const badge = document.createElement('span');
        badge.className = 'status';
        badge.dataset.status = product.active ? 'active' : 'inactive';
        badge.textContent = product.active ? 'Active' : 'Inactive';
        row.insertCell().append(badge);

        const actions = document.createElement('div');
        actions.className = 'product-row-actions';
        const edit = makeAction('Edit', product, () => openEditor(product.productId));
        const toggle = makeAction(product.active ? 'Deactivate' : 'Reactivate', product, () => openStatus(product));
        edit.dataset.productId = product.productId;
        actions.append(edit, toggle);
        row.insertCell().append(actions);
        return row;
    }

    function makeAction(label, product, action) {
        const button = document.createElement('button');
        button.className = 'button button-secondary';
        button.type = 'button';
        button.textContent = label;
        button.setAttribute('aria-label', `${label} ${product.productName}`);
        button.addEventListener('click', action);
        return button;
    }

    async function load() {
        clearTimeout(searchTimer);
        catalogRequest?.abort();
        const controller = new AbortController();
        catalogRequest = controller;
        const query = new URLSearchParams({ search: search.value.trim(), category: category.value, status: status.value });
        errorNotice.hidden = true;
        table.setAttribute('aria-busy', 'true');
        message.textContent = 'Loading products…';

        try {
            const data = await request(`${endpoint}?${query}`, { signal: controller.signal });
            if (controller.signal.aborted) return;

            for (const key of ['total', 'active', 'inactive']) {
                document.getElementById(`products-${key}`).textContent = countFormat.format(data.counts[key]);
            }
            const currentCategory = query.get('category');
            const categories = data.categories.filter(Boolean);
            const visibleCategories = currentCategory && !categories.includes(currentCategory)
                ? [...categories, currentCategory]
                : categories;
            category.replaceChildren(new Option('All categories', ''), ...visibleCategories.map((value) => new Option(value, value)));
            category.value = currentCategory;
            categorySuggestions.replaceChildren(...categories.map((value) => new Option(value, value)));
            rows.replaceChildren(...data.products.map(productRow));

            if (data.products.length) {
                const count = countFormat.format(data.products.length);
                message.textContent = `${count} ${data.products.length === 1 ? 'product' : 'products'} shown`;
            } else {
                message.textContent = data.counts.total ? 'No products match these filters.' : 'No products yet. Add a product to start your catalog.';
            }
        } catch (error) {
            if (controller.signal.aborted) return;
            rows.replaceChildren();
            message.textContent = 'Product results are unavailable.';
            errorMessage.textContent = error.message === 'Failed to fetch' ? 'Could not reach the product catalog. Try again.' : error.message;
            errorNotice.hidden = false;
        } finally {
            if (!controller.signal.aborted) table.setAttribute('aria-busy', 'false');
        }
    }

    function clearEditorErrors() {
        setNotice(editorError, '');
        for (const field of form.querySelectorAll('[aria-invalid]')) {
            field.removeAttribute('aria-invalid');
            field.removeAttribute('aria-errormessage');
        }
    }

    async function openEditor(productId) {
        if (saving) return;
        detailRequest?.abort();
        editingId = productId;
        editorHeading.textContent = productId ? 'Edit Product' : 'Add Product';
        clearEditorErrors();
        form.reset();
        editorFields.disabled = saveButton.disabled = Boolean(productId);
        editorLoading.hidden = !productId;
        editor.showModal();
        if (!productId) return;

        const controller = new AbortController();
        detailRequest = controller;
        try {
            const product = await request(`${endpoint}/${productId}`, { signal: controller.signal });
            if (controller.signal.aborted || !editor.open) return;
            for (const field of editorFields.elements) {
                field.value = product[field.name] ?? '';
            }
            editorFields.disabled = saveButton.disabled = false;
            form.elements.productName.focus();
        } catch (error) {
            if (!controller.signal.aborted && editor.open) setNotice(editorError, error.message);
        } finally {
            if (!controller.signal.aborted) editorLoading.hidden = true;
        }
    }

    function openStatus(product) {
        if (saving) return;
        statusProduct = product;
        statusHeading.textContent = `${product.active ? 'Deactivate' : 'Reactivate'} ${product.productName}?`;
        statusDetails.textContent = product.active
            ? 'The product will be hidden from new selections. Existing quotes and orders will keep their references.'
            : 'The product will be available for new customer selections again.';
        confirmButton.textContent = product.active ? 'Deactivate product' : 'Reactivate product';
        setNotice(statusError, '');
        statusDialog.showModal();
    }

    function save(url, method, data) {
        return request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    }

    async function refreshAfterSave(text, productId) {
        setNotice(feedback, text);
        onChange();
        if (panel.hidden) return;
        await load();
        if (!panel.hidden && document.activeElement === document.body) {
            (rows.querySelector(`[data-product-id="${productId}"]`) || addButton).focus();
        }
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saving) return;
        clearEditorErrors();
        const product = Object.fromEntries(new FormData(form));
        const id = editingId;
        saving = editorFields.disabled = saveButton.disabled = true;

        try {
            const result = await save(id ? `${endpoint}/${id}` : endpoint, id ? 'PUT' : 'POST', product);
            editor.close();
            await refreshAfterSave(id ? 'Product updated.' : 'Product added.', result.productId);
        } catch (error) {
            const messages = Object.values(error.fields || {});
            setNotice(editorError, messages.length ? messages.join(' ') : error.message);
            editorFields.disabled = false;
            for (const fieldName of Object.keys(error.fields || {})) {
                const field = form.elements.namedItem(fieldName);
                if (field) {
                    field.setAttribute('aria-invalid', 'true');
                    field.setAttribute('aria-errormessage', editorError.id);
                }
            }
            form.querySelector('[aria-invalid="true"]')?.focus();
        } finally {
            saving = editorFields.disabled = saveButton.disabled = false;
        }
    });

    confirmButton.addEventListener('click', async () => {
        if (saving) return;
        const { productId, active } = statusProduct;
        saving = confirmButton.disabled = true;
        setNotice(statusError, '');
        try {
            await save(`${endpoint}/${productId}`, 'PATCH', { active: !active });
            statusDialog.close();
            await refreshAfterSave(active ? 'Product deactivated.' : 'Product reactivated.', productId);
        } catch (error) {
            setNotice(statusError, error.message);
        } finally {
            saving = confirmButton.disabled = false;
        }
    });

    addButton.addEventListener('click', () => openEditor());
    document.getElementById('products-retry').addEventListener('click', () => {
        search.focus();
        load();
    });
    filters.addEventListener('submit', (event) => {
        event.preventDefault();
        load();
    });
    search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        catalogRequest?.abort();
        searchTimer = setTimeout(load, 200);
    });
    category.addEventListener('change', load);
    status.addEventListener('change', load);

    document.getElementById('cancel-product').addEventListener('click', () => {
        if (!saving) editor.close();
    });
    document.getElementById('cancel-product-status').addEventListener('click', () => {
        if (!saving) statusDialog.close();
    });
    for (const dialog of [editor, statusDialog]) {
        dialog.addEventListener('cancel', (event) => {
            if (saving) event.preventDefault();
        });
    }
    editor.addEventListener('close', () => {
        if (!editor.open) detailRequest?.abort();
    });

    return {
        load,
        leave() {
            clearTimeout(searchTimer);
            catalogRequest?.abort();
            detailRequest?.abort();
            if (editor.open) editor.close();
            if (statusDialog.open) statusDialog.close();
        }
    };
}

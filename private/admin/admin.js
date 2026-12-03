'use strict';

const sidebar = document.querySelector('.sidebar');
const workspace = document.querySelector('.workspace');
const menuToggle = document.querySelector('.menu-toggle');
const closeMenu = document.querySelector('.sidebar-close');
const backdrop = document.querySelector('.sidebar-backdrop');
// Match the drawer breakpoint in admin.css.
const compactLayout = window.matchMedia('(width < 1024px)');
const navLinks = Array.from(document.querySelectorAll('.sidebar-nav a[href^="#"]'));
const pageHeading = document.getElementById('page-heading');
const overviewPanel = document.getElementById('overview-panel');
const productsPanel = document.getElementById('products-panel');
const projectRequestsPanel = document.getElementById('project-requests-panel');
const quotesPanel = document.getElementById('quotes-panel');
const ordersPanel = document.getElementById('orders-panel');
const billingPanel = document.getElementById('billing-panel');
const disputesPanel = document.getElementById('disputes-panel');
const placeholderPanel = document.getElementById('placeholder-panel');
const loadingNotice = document.getElementById('overview-loading');
const errorNotice = document.getElementById('overview-error');
const requestsCard = document.querySelector('.requests-card');
const requestsBody = document.getElementById('recent-requests');
const requestsMessage = document.getElementById('requests-message');
const statFields = Array.from(overviewPanel.querySelectorAll('.stat-value'));

const countFormat = new Intl.NumberFormat('en-US');
const usdFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
let loading = false;
let refreshOverview = false;
let quoteRequest;
function refreshVisibleOverview() {
    if (!overviewPanel.hidden) loadOverview(true);
}

const productCatalog = createProductCatalog({
    countFormat, usdFormat, onChange: refreshVisibleOverview
});
const projectRequests = createProjectRequests({
    countFormat, usdFormat, dateFormat, onChange: refreshVisibleOverview,
    onQuotes(requestId, compose) {
        quoteRequest = { requestId, compose };
        window.location.hash = '#quotes-negotiations';
    }
});
const quoteWorkspace = createQuoteWorkspace({ onChange: refreshVisibleOverview });
const orderWorkspace = createOrderWorkspace({ onChange: refreshVisibleOverview });
const billingWorkspace = createBillingWorkspace({ onChange: refreshVisibleOverview });
const disputeWorkspace = createDisputeWorkspace({ onChange: refreshVisibleOverview });

function setSidebarOpen(open) {
    const isDrawerOpen = compactLayout.matches && open;
    document.body.classList.toggle('sidebar-open', isDrawerOpen);
    menuToggle.setAttribute('aria-expanded', String(isDrawerOpen));
    sidebar.inert = compactLayout.matches && !isDrawerOpen;
    workspace.inert = isDrawerOpen;
    backdrop.hidden = !isDrawerOpen;
}

function dismissSidebar() {
    setSidebarOpen(false);
    menuToggle.focus();
}

menuToggle.addEventListener('click', () => {
    setSidebarOpen(true);
    closeMenu.focus();
});
closeMenu.addEventListener('click', dismissSidebar);
backdrop.addEventListener('click', dismissSidebar);
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !backdrop.hidden) {
        dismissSidebar();
    }
});
compactLayout.addEventListener('change', () => {
    const focusWasInSidebar = sidebar.contains(document.activeElement);
    setSidebarOpen(false);
    if (focusWasInSidebar) {
        const currentLink = navLinks.find((link) => link.hasAttribute('aria-current'));
        (compactLayout.matches ? menuToggle : currentLink).focus();
    }
});

document.querySelector('.skip-link').addEventListener('click', (event) => {
    event.preventDefault();
    document.getElementById('main-content').focus();
});

function renderPage(moveFocus = false) {
    const currentLink = navLinks.find((link) => link.hash === window.location.hash) || navLinks[0];
    const isOverview = currentLink === navLinks[0];
    const isProducts = currentLink.hash === '#flooring-products';
    const isProjectRequests = currentLink.hash === '#project-requests';
    const isQuotes = currentLink.hash === '#quotes-negotiations';
    const isOrders = currentLink.hash === '#installation-orders';
    const isBilling = currentLink.hash === '#billing';
    const isDisputes = currentLink.hash === '#disputes';
    for (const link of navLinks) {
        if (link === currentLink) {
            link.setAttribute('aria-current', 'page');
        } else {
            link.removeAttribute('aria-current');
        }
    }

    const title = currentLink.dataset.title || currentLink.textContent.trim();
    pageHeading.textContent = title;
    document.title = `${title} | Flooring Co.`;
    overviewPanel.hidden = !isOverview;
    productsPanel.hidden = !isProducts;
    projectRequestsPanel.hidden = !isProjectRequests;
    quotesPanel.hidden = !isQuotes;
    ordersPanel.hidden = !isOrders;
    billingPanel.hidden = !isBilling;
    disputesPanel.hidden = !isDisputes;
    placeholderPanel.hidden = isOverview || isProducts || isProjectRequests || isQuotes || isOrders || isBilling || isDisputes;
    setSidebarOpen(false);

    if (!isProducts) {
        productCatalog.leave();
    }
    if (!isProjectRequests) {
        projectRequests.leave();
    }
    if (!isQuotes) quoteWorkspace.leave();
    if (!isOrders) orderWorkspace.leave();
    if (!isBilling) billingWorkspace.leave();
    if (!isDisputes) disputeWorkspace.leave();
    if (moveFocus) {
        pageHeading.focus();
    }
    if (isOverview) {
        loadOverview();
    } else if (isProducts) {
        productCatalog.load();
    } else if (isProjectRequests) {
        projectRequests.load();
    } else if (isQuotes) {
        quoteWorkspace.load();
        if (quoteRequest) {
            const { requestId, compose } = quoteRequest;
            quoteRequest = null;
            quoteWorkspace.openRequest(requestId, { compose });
        }
    } else if (isOrders) {
        orderWorkspace.load();
    } else if (isBilling) {
        billingWorkspace.load();
    } else if (isDisputes) {
        disputeWorkspace.load();
    }
}

sidebar.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (!backdrop.hidden && link?.pathname === window.location.pathname && link.hash === window.location.hash) {
        setSidebarOpen(false);
        pageHeading.focus();
    }
});
window.addEventListener('hashchange', () => renderPage(true));

function createRequestRow(request) {
    const row = document.createElement('tr');
    const status = document.createElement('span');
    status.textContent = request.status
        ? request.status.charAt(0).toUpperCase() + request.status.slice(1)
        : 'Not set';
    status.className = 'status';
    status.dataset.status = request.status || '';

    const submitted = request.submissionDate
        ? dateFormat.format(new Date(`${request.submissionDate}T00:00:00Z`))
        : '—';

    for (const value of [`#${request.requestId}`, request.customerName, request.serviceAddress, status, submitted]) {
        row.insertCell().append(value);
    }
    return row;
}

async function loadOverview(afterAdminChange = false) {
    if (loading) {
        refreshOverview ||= afterAdminChange;
        return;
    }
    loading = true;
    loadingNotice.hidden = false;
    errorNotice.hidden = true;
    requestsCard.setAttribute('aria-busy', 'true');
    requestsBody.replaceChildren();
    requestsMessage.textContent = 'Retrieving project requests…';
    requestsMessage.hidden = false;
    for (const field of statFields) {
        field.textContent = '—';
    }

    try {
        const response = await fetch('/api/admin/overview');
        if (!response.ok) {
            throw new Error(`Overview request failed (${response.status})`);
        }

        const { stats, recentRequests } = await response.json();
        const rows = recentRequests.map(createRequestRow);
        for (const field of statFields) {
            const formatter = field.id === 'totalPaymentsReceived' ? usdFormat : countFormat;
            field.textContent = formatter.format(stats[field.id]);
        }
        requestsBody.replaceChildren(...rows);
        requestsMessage.textContent = 'No project requests yet.';
        requestsMessage.hidden = rows.length > 0;
    } catch {
        errorNotice.hidden = false;
        requestsMessage.textContent = 'Project requests are unavailable.';
    } finally {
        loading = false;
        loadingNotice.hidden = true;
        requestsCard.setAttribute('aria-busy', 'false');
        if (refreshOverview) {
            refreshOverview = false;
            if (!overviewPanel.hidden) loadOverview();
        }
    }
}

document.getElementById('retry-overview').addEventListener('click', () => {
    pageHeading.focus();
    loadOverview();
});

renderPage();

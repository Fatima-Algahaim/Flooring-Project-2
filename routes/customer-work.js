const db = require('../dbService');
const quotes = require('../quoteService');
const { listCustomerOrders } = require('../orderService');
const bills = require('../billingService');
const disputes = require('../disputeService');
const { WorkflowError, workflowRouter, workflowErrorHandler } = require('../workflowUtils');

const router = workflowRouter();
router.use((req, res, next) => {
    if (!req.session.client_id) return res.status(401).json({ message: 'Please log in first.' });
    next();
});

router.get('/quotes', async (req, res) => {
    const clientId = req.session.client_id;
    const [projects] = await db.execute(`
        SELECT request_id AS requestId, service_address AS serviceAddress, status
        FROM requests WHERE client_id = ? ORDER BY request_id DESC
    `, [clientId]);
    const details = await Promise.all(projects.map(async (project) => {
        const scope = { clientId, requestId: project.requestId };
        const [history, negotiations] = await Promise.all([
            quotes.getCustomerQuotes(scope),
            quotes.getCustomerNegotiations(scope)
        ]);
        return { ...project, quotes: await Promise.all(history.quotes.map(quote =>
            quotes.getCustomerQuote({ ...scope, quoteId: quote.quoteId }))), negotiations: negotiations.messages };
    }));
    res.json({ projects: details });
});

router.post('/quotes/:requestId/:action', async (req, res) => {
    const { requestId, action } = req.params;
    const clientId = req.session.client_id;
    const { quote_id: quoteId, proposed_price: proposedPrice, message } = req.body || {};
    const scope = { clientId, requestId, quoteId };
    if (action === 'cancel') {
        const canceled = await quotes.cancelRequest(scope);
        return res.json({ ...canceled, message: 'Project request canceled.' });
    }
    if (action === 'accept') {
        const accepted = await quotes.acceptQuote(scope);
        return res.status(accepted.idempotent ? 200 : 201).json({
            ...accepted, message: 'Quote accepted and installation order created.'
        });
    }
    if (action === 'reject') {
        const declined = await quotes.declineQuote({ ...scope, status: 'rejected', message });
        return res.json({ ...declined, message: 'Quote declined. Anna can still send a revised offer.' });
    }
    if (action === 'negotiate') {
        const note = typeof message === 'string' && message.trim() ? message :
            (proposedPrice != null && proposedPrice !== '' ? 'Counterproposal' : message);
        const counterproposal = await quotes.submitCounterproposal({ ...scope, message: note, proposedPrice });
        return res.status(201).json({ ...counterproposal, message: 'Counterproposal or note sent.' });
    }
    throw new WorkflowError(400, 'Unknown quote action.');
});

router.get('/orders', async (req, res) => {
    res.json(await listCustomerOrders(req.session.client_id));
});

router.get('/bills', async (req, res) => {
    const clientId = req.session.client_id;
    const [{ bills: versions }, [[client]], cases] = await Promise.all([
        bills.getCustomerBills({ clientId }),
        db.execute('SELECT card_last_four AS cardLastFour FROM clients WHERE client_id = ?', [clientId]),
        disputes.getCustomerDisputes({ clientId })
    ]);
    const current = versions.filter(bill => bill.isCurrent);
    const orders = await Promise.all(current.map(async (bill) => {
        const detail = await bills.getCustomerBill({ clientId, billId: bill.billId });
        const historical = await Promise.all(detail.versions.filter(version => !version.isCurrent).map(version =>
            bills.getCustomerBill({ clientId, billId: version.billId })));
        return { current: detail, historical };
    }));
    res.json({ orders, cardLastFour: client?.cardLastFour, disputes: cases.disputes });
});

router.get('/bills/:billId', async (req, res) => {
    res.json(await bills.getCustomerBill({ clientId: req.session.client_id, billId: req.params.billId }));
});

router.post('/bills/:billId/payments', async (req, res) => {
    const { amount, idempotencyKey } = req.body || {};
    const payment = await bills.recordCustomerPayment({
        clientId: req.session.client_id, billId: req.params.billId, amount, idempotencyKey
    });
    res.status(payment.idempotent ? 200 : 201).json({ ...payment, message: 'Demo payment recorded.' });
});

router.post('/bills/:billId/disputes', async (req, res) => {
    const opened = await disputes.openCustomerDispute({
        clientId: req.session.client_id, billId: req.params.billId, reason: req.body?.reason
    });
    res.status(201).json({ ...opened, message: 'Bill dispute sent.' });
});

router.get('/disputes/:disputeId', async (req, res) => {
    res.json(await disputes.getCustomerDispute({ clientId: req.session.client_id, disputeId: req.params.disputeId }));
});

router.post('/disputes/:disputeId/responses', async (req, res) => {
    const response = await disputes.replyAsCustomer({
        clientId: req.session.client_id, disputeId: req.params.disputeId, message: req.body?.message
    });
    res.status(201).json({ ...response, message: 'Reply sent.' });
});

router.use(workflowErrorHandler);
module.exports = router;

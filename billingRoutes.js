const billing = require('./billingService');
const { workflowRouter, workflowErrorHandler } = require('./workflowUtils');

const adminBills = workflowRouter();
adminBills.get('/', async (req, res) => res.json(await billing.listBills(req.query)));
adminBills.get('/eligible-orders', async (req, res) => res.json(await billing.eligibleOrders()));
adminBills.get('/payment-clock', async (req, res) => res.json(await billing.paymentClock()));
adminBills.get('/orders/:orderId/draft', async (req, res) => res.json(await billing.billDraft(req.params.orderId)));
adminBills.post('/', async (req, res) => res.status(201).json(await billing.createBill(req.body)));
adminBills.get('/:billId', async (req, res) => res.json(await billing.getBill(req.params.billId)));
adminBills.get('/:billId/revisions', async (req, res) => res.json(await billing.listBillVersions(req.params.billId)));
adminBills.post('/:billId/revisions', async (req, res) => res.status(201).json(await billing.reviseBill(req.params.billId, req.body)));
adminBills.get('/:billId/payments', async (req, res) => res.json(await billing.listPayments(req.params.billId)));
adminBills.post('/:billId/payments', async (req, res) => {
    const result = await billing.recordPayment(req.params.billId, req.body);
    res.status(result.idempotent ? 200 : 201).json(result);
});
adminBills.use(workflowErrorHandler);

module.exports = adminBills;

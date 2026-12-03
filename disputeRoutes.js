const disputes = require('./disputeService');
const { workflowRouter, workflowErrorHandler } = require('./workflowUtils');

const adminDisputes = workflowRouter();
adminDisputes.get('/', async (req, res) => res.json(await disputes.listDisputes(req.query)));
adminDisputes.get('/:disputeId', async (req, res) => res.json(await disputes.getDispute(req.params.disputeId)));
adminDisputes.post('/:disputeId/responses', async (req, res) =>
    res.status(201).json(await disputes.respond(req.params.disputeId, req.body)));
adminDisputes.patch('/:disputeId/status', async (req, res) =>
    res.json(await disputes.updateStatus(req.params.disputeId, req.body)));
adminDisputes.use(workflowErrorHandler);

module.exports = adminDisputes;

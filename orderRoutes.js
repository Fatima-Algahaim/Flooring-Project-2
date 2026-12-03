const orders = require('./orderService');
const { workflowRouter, workflowErrorHandler } = require('./workflowUtils');

const adminOrders = workflowRouter();
adminOrders.get('/', async (req, res) => res.json(await orders.listOrders(req.query)));
adminOrders.get('/:orderId', async (req, res) => res.json(await orders.getOrder(req.params.orderId)));
adminOrders.patch('/:orderId/schedule', async (req, res) => res.json(await orders.updateSchedule(req.params.orderId, req.body)));
adminOrders.patch('/:orderId/status', async (req, res) => res.json(await orders.updateOrderStatus(req.params.orderId, req.body)));
adminOrders.post('/:orderId/completion', async (req, res) => res.json(await orders.completeOrder(req.params.orderId, req.body)));
adminOrders.use(workflowErrorHandler);

module.exports = adminOrders;

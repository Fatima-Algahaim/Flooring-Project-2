const quotes = require('./quoteService');
const { workflowRouter, workflowErrorHandler } = require('./workflowUtils');

const adminQuotes = workflowRouter();
adminQuotes.get('/', async (req, res) => res.json(await quotes.listQuotes(req.query)));
adminQuotes.get('/:quoteId', async (req, res) => res.json(await quotes.getQuote(req.params.quoteId)));
adminQuotes.use(workflowErrorHandler);

const quoteRequestRoutes = workflowRouter();
quoteRequestRoutes.get('/quotes', async (req, res) => res.json(await quotes.listRequestQuotes(req.requestId)));
quoteRequestRoutes.post('/quotes', async (req, res) => res.status(201).json(await quotes.createQuote(req.requestId, req.body)));
quoteRequestRoutes.get('/negotiations', async (req, res) => res.json(await quotes.listNegotiations(req.requestId)));
quoteRequestRoutes.post('/negotiations', async (req, res) => res.status(201).json(await quotes.respondAsAnna(req.requestId, req.body)));
quoteRequestRoutes.use(workflowErrorHandler);

module.exports = { adminQuotes, quoteRequestRoutes };

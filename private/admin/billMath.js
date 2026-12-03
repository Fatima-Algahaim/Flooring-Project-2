'use strict';

(() => {
    const quote = typeof module !== 'undefined' ? require('./quoteMath') : window.quoteMath;
    const types = Object.freeze({ material: 'Flooring and materials', labor: 'Labor', other: 'Additional charges', discount: 'Discount' });
    const groups = { material: 'materialCost', labor: 'laborCost', other: 'otherCharges', discount: 'discount' };

    function calculate(lines) {
        if (!Array.isArray(lines) || lines.length < 1 || lines.length > 100) throw new RangeError('Add between 1 and 100 bill items.');
        const totals = { materialCost: 0n, laborCost: 0n, otherCharges: 0n, discount: 0n };
        const items = lines.map((line, index) => {
            if (!line || !Object.hasOwn(types, line.type)) throw new RangeError(`Choose a charge type for line ${index + 1}.`);
            const description = typeof line.description === 'string' ? line.description.trim() : '';
            if (!description || description.length > 255) throw new RangeError(`Line ${index + 1} needs a description of up to 255 characters.`);
            const quantity = quote.hundredths(line.quantity, `Line ${index + 1} quantity`, { min: 1n });
            const price = quote.hundredths(line.unitPrice, `Line ${index + 1} unit price`, { max: 9999999999n });
            const subtotal = (quantity * price + 50n) / 100n;
            totals[groups[line.type]] += subtotal;
            return { type: line.type, description, quantity: quote.decimal(quantity), unitPrice: quote.decimal(price), subtotal: quote.decimal(subtotal) };
        });
        totals.subtotal = totals.materialCost + totals.laborCost + totals.otherCharges;
        totals.totalAmount = totals.subtotal - totals.discount;
        if (totals.totalAmount < 0n) throw new RangeError('Discounts cannot exceed the charges.');
        if (Object.values(totals).some((value) => value > 999999999999n)) throw new RangeError('The bill exceeds the supported amount.');
        return { items, ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, quote.decimal(value)])) };
    }

    const billMath = { types, calculate };
    if (typeof module !== 'undefined') module.exports = billMath;
    else window.billMath = billMath;
})();

'use strict';

(() => {
    const types = Object.freeze({
        material: { label: 'Flooring materials', group: 'materialCost' },
        removal: { label: 'Flooring removal', group: 'laborCost' },
        installation: { label: 'Installation labor', group: 'laborCost' },
        underlayment: { label: 'Underlayment', group: 'otherCharges' },
        trim: { label: 'Trim/baseboard work', group: 'laborCost' },
        stairs: { label: 'Stairs', group: 'laborCost' },
        delivery: { label: 'Delivery', group: 'otherCharges' },
        other: { label: 'Other charges', group: 'otherCharges' },
        discount: { label: 'Discount', group: 'discount' }
    });

    function hundredths(value, label, { min = 0n, max = 999999999999n } = {}) {
        const text = typeof value === 'string' ? value.trim() : value;
        if (!['string', 'number'].includes(typeof text) || !/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(String(text))) {
            const qualifier = min > 0n ? 'a positive' : 'a nonnegative';
            throw new RangeError(`${label} must be ${qualifier} number with up to two decimal places.`);
        }
        const [whole, fraction = ''] = String(text).split('.');
        if (whole.replace(/^0+/, '').length > 10) throw new RangeError(`${label} is out of range.`);
        const scaled = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0'));
        if (scaled < min || scaled > max) throw new RangeError(`${label} is out of range.`);
        return scaled;
    }

    function decimal(value) {
        const magnitude = value < 0n ? -value : value;
        return `${value < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`;
    }

    function calculateItem(item, room, product) {
        if (!Object.hasOwn(types, item.itemType)) throw new RangeError('Choose a valid line item type.');
        const material = item.itemType === 'material';
        const price = hundredths(item.unitPrice === '' || item.unitPrice == null ? product?.unitPrice : item.unitPrice,
            'Unit price', { max: 9999999999n });
        let quantity;
        let area = null;
        let waste = 0n;
        let unit = String(item.pricingUnit || '').trim() || null;

        if (material) {
            if (!room || !product) throw new RangeError('Choose a room and flooring product.');
            waste = hundredths(item.wastePercentage === '' || item.wastePercentage == null ? 0 : item.wastePercentage,
                'Waste percentage', { max: 99999n });
            const base = hundredths(room.squareFootage, 'Room area', { min: 1n });
            // Keep the exact area until calculating whole boxes. Store areas to the schema's two decimal places.
            const areaNumerator = base * (10000n + waste);
            area = (areaNumerator + 5000n) / 10000n;
            unit = product.pricingUnit;
            const normalizedUnit = unit.trim().toLowerCase();
            if (normalizedUnit === 'sqft') {
                quantity = area;
            } else if (normalizedUnit === 'box') {
                const coverage = hundredths(product.coveragePerBox, 'Coverage per box', { min: 1n });
                const boxArea = 10000n * coverage;
                quantity = ((areaNumerator + boxArea - 1n) / boxArea) * 100n;
            }
        } else if (item.estimatedSqft != null && item.estimatedSqft !== '') {
            area = hundredths(item.estimatedSqft, 'Estimated area');
        }

        quantity ??= hundredths(item.quantity, 'Quantity', { min: 1n });
        const subtotal = (quantity * price + 50n) / 100n;
        for (const [label, value] of [['Quantity', quantity], ['Estimated area', area], ['Line subtotal', subtotal]]) {
            if (value != null && value > 999999999999n) throw new RangeError(`${label} is out of range.`);
        }
        return { quantity: decimal(quantity), wastePercentage: decimal(waste), estimatedSqft: area == null ? null : decimal(area),
            pricingUnit: unit, unitPrice: decimal(price), subtotal: decimal(subtotal) };
    }

    function totals(items) {
        const amounts = { materialCost: 0n, laborCost: 0n, otherCharges: 0n, discount: 0n };
        for (const item of items) {
            amounts[types[item.itemType].group] += hundredths(item.subtotal, 'Subtotal');
        }
        amounts.totalPrice = amounts.materialCost + amounts.laborCost + amounts.otherCharges - amounts.discount;
        if (amounts.totalPrice < 0n) throw new RangeError('Discounts cannot exceed the quoted charges.');
        if (Object.values(amounts).some(value => value > 999999999999n)) throw new RangeError('Quote totals are out of range.');
        return Object.fromEntries(Object.entries(amounts).map(([key, value]) => [key, decimal(value)]));
    }

    const quoteMath = { types, hundredths, decimal, calculateItem, totals };
    if (typeof module !== 'undefined') module.exports = quoteMath;
    else window.quoteMath = quoteMath;
})();

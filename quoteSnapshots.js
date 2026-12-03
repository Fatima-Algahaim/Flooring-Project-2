const prefix = 'Flooring Co. quote snapshot v1\n';

function packQuoteNotes(notes, materials) {
    if (!materials.length) return notes;
    const labels = {};
    for (const line of materials) {
        labels[`${line.roomId}:${line.productId}`] = { roomName: line.roomName, productName: line.productName };
    }
    return prefix + JSON.stringify({ notes, labels });
}

function unpackQuoteNotes(value) {
    if (value?.startsWith(prefix)) {
        try {
            const data = JSON.parse(value.slice(prefix.length));
            if (data && data.labels && (data.notes === null || typeof data.notes === 'string')) return data;
        } catch {
            // Legacy notes are plain text and may happen to start with this prefix.
        }
    }
    return { notes: value, labels: {} };
}

module.exports = { packQuoteNotes, unpackQuoteNotes };

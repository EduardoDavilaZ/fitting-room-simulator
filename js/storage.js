const TOTAL_ROOMS = 25;
const STORAGE_KEY = 'fitting_rooms_ml_vision_v3';

function createInitialState() {
    return {
        similarityThreshold: 0.78,
        objects: {},
        lastObjectId: null
    };
}

function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return createInitialState();
        const parsed = JSON.parse(raw);
        return {
            similarityThreshold: typeof parsed.similarityThreshold === 'number' ? parsed.similarityThreshold : 0.78,
            objects: parsed && typeof parsed.objects === 'object' ? parsed.objects : {},
            lastObjectId: parsed && parsed.lastObjectId ? parsed.lastObjectId : null
        };
    } catch {
        return createInitialState();
    }
}

function saveState(stateObj) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stateObj));
}

function getOccupiedRoomsSet(stateObj) {
    return new Set(
        Object.values(stateObj.objects)
            .filter(o => o.status === 'IN_ROOM')
            .map(o => o.roomNumber)
    );
}

function assignRandomFreeRoom(stateObj, extraReservedRoom = null) {
    const reserved = getOccupiedRoomsSet(stateObj);
    if (extraReservedRoom) reserved.add(extraReservedRoom);

    const freeRooms = [];
    for (let room = 1; room <= TOTAL_ROOMS; room++) {
        if (!reserved.has(room)) freeRooms.push(room);
    }
    if (freeRooms.length === 0) return null;
    const idx = Math.floor(Math.random() * freeRooms.length);
    return freeRooms[idx];
}

function normalizeVector(vec) {
    let sumSq = 0;
    for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
    const norm = Math.sqrt(sumSq);
    if (norm === 0) return vec;
    return vec.map(v => v / norm);
}

function averageNormalizedVectors(vectors) {
    if (!vectors || vectors.length === 0) return null;
    const len = vectors[0].length;
    const avg = new Array(len).fill(0);
    for (const v of vectors) {
        for (let i = 0; i < len; i++) avg[i] += v[i];
    }
    for (let i = 0; i < len; i++) avg[i] /= vectors.length;
    return normalizeVector(avg);
}

function cosineSimilarity(vecA, vecB) {
    if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length !== vecB.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < vecA.length; i++) {
        dot += vecA[i] * vecB[i];
        normA += vecA[i] * vecA[i];
        normB += vecB[i] * vecB[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
}

function findMatchingObject(stateObj, embedding) {
    let bestId = null;
    let bestScore = -1;

    for (const [id, record] of Object.entries(stateObj.objects)) {
        const s1 = record.embedding ? cosineSimilarity(embedding, record.embedding) : 0;
        const s2 = record.altEmbedding ? cosineSimilarity(embedding, record.altEmbedding) : 0;
        const score = Math.max(s1, s2);
        if (score > bestScore) {
            bestScore = score;
            bestId = id;
        }
    }

    if (bestId && bestScore >= stateObj.similarityThreshold) {
        return { objId: bestId, score: bestScore };
    }
    return null;
}
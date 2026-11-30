/**
 * FO Network Mapper - KMZ & KML Importer Module
 * Membaca file .kmz (arsip ZIP + doc.kml) dan .kml secara langsung di browser (Desktop & HP)
 * tanpa dependensi library eksternal agar tetap berjalan cepat & offline-ready.
 */

let pendingKmzImportData = null;

// --- 1. PURE-JS RFC 1951 DEFLATE INFLATE FALLBACK (UNTUK BROWSER HP LAMA / OFFLINE) ---
const INFLATE_LEN_BASE = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
];
const INFLATE_LEN_EXTRA = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
];
const INFLATE_DIST_BASE = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577
];
const INFLATE_DIST_EXTRA = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
];
const INFLATE_CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildHuffmanTable(lengths, numSyms) {
    let maxBits = 0;
    const count = new Int32Array(16);
    for (let i = 0; i < numSyms; i++) {
        const len = lengths[i] || 0;
        if (len > maxBits) maxBits = len;
        if (len > 0) count[len]++;
    }
    if (maxBits === 0) {
        return { maxBits: 1, table: new Int32Array(2).fill(-1) };
    }

    const nextCode = new Int32Array(16);
    let code = 0;
    for (let bits = 1; bits <= maxBits; bits++) {
        code = (code + count[bits - 1]) << 1;
        nextCode[bits] = code;
    }

    const tableSize = 1 << maxBits;
    const table = new Int32Array(tableSize).fill(-1);

    for (let sym = 0; sym < numSyms; sym++) {
        const len = lengths[sym] || 0;
        if (len === 0) continue;
        const c = nextCode[len]++;
        // Reverse bits of c (length len) because DEFLATE reads LSB-first
        let rev = 0;
        for (let b = 0; b < len; b++) {
            rev = (rev << 1) | ((c >>> b) & 1);
        }
        const fillStep = 1 << len;
        const packed = (sym << 5) | len;
        for (let idx = rev; idx < tableSize; idx += fillStep) {
            table[idx] = packed;
        }
    }
    return { maxBits, table };
}

function inflateRawSync(src) {
    let bytePos = 0;
    let bitBuf = 0;
    let bitCount = 0;

    function ensureBits(n) {
        while (bitCount < n) {
            if (bytePos >= src.length) {
                throw new Error('Data kompresi KMZ terpotong atau rusak.');
            }
            bitBuf |= (src[bytePos++] << bitCount);
            bitCount += 8;
        }
    }

    function readBits(n) {
        if (n === 0) return 0;
        ensureBits(n);
        const val = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCount -= n;
        return val;
    }

    function decodeSymbol(huff) {
        ensureBits(1);
        // Peek up to maxBits without overflowing bytePos if remaining bits suffice
        while (bitCount < huff.maxBits && bytePos < src.length) {
            bitBuf |= (src[bytePos++] << bitCount);
            bitCount += 8;
        }
        const mask = (1 << huff.maxBits) - 1;
        const entry = huff.table[bitBuf & mask];
        if (entry === -1) {
            throw new Error('Kode Huffman tidak valid dalam arsip KMZ.');
        }
        const len = entry & 31;
        if (len > bitCount) {
            throw new Error('Data Huffman KMZ terpotong.');
        }
        bitBuf >>>= len;
        bitCount -= len;
        return entry >>> 5;
    }

    // Build fixed Huffman tables once
    const fixedLitLen = new Uint8Array(288);
    for (let i = 0; i <= 143; i++) fixedLitLen[i] = 8;
    for (let i = 144; i <= 255; i++) fixedLitLen[i] = 9;
    for (let i = 256; i <= 279; i++) fixedLitLen[i] = 7;
    for (let i = 280; i <= 287; i++) fixedLitLen[i] = 8;
    const fixedDist = new Uint8Array(32).fill(5);
    const fixedLitTree = buildHuffmanTable(fixedLitLen, 288);
    const fixedDistTree = buildHuffmanTable(fixedDist, 32);

    let out = new Uint8Array(Math.max(1024, src.length * 4));
    let outLen = 0;

    function ensureOutCapacity(needed) {
        if (outLen + needed <= out.length) return;
        let nextCap = out.length * 2;
        while (nextCap < outLen + needed) nextCap *= 2;
        const next = new Uint8Array(nextCap);
        next.set(out.subarray(0, outLen));
        out = next;
    }

    let bfinal = 0;
    do {
        bfinal = readBits(1);
        const btype = readBits(2);

        if (btype === 0) {
            // Stored (uncompressed) block
            bitBuf = 0;
            bitCount = 0;
            if (bytePos + 4 > src.length) throw new Error('Blok uncompressed KMZ rusak.');
            const len = src[bytePos] | (src[bytePos + 1] << 8);
            const nlen = src[bytePos + 2] | (src[bytePos + 3] << 8);
            bytePos += 4;
            if ((len ^ 0xffff) !== nlen) throw new Error('Checksum panjang blok KMZ tidak cocok.');
            if (bytePos + len > src.length) throw new Error('Data blok KMZ terpotong.');
            ensureOutCapacity(len);
            out.set(src.subarray(bytePos, bytePos + len), outLen);
            outLen += len;
            bytePos += len;
        } else if (btype === 1 || btype === 2) {
            let litTree = fixedLitTree;
            let distTree = fixedDistTree;

            if (btype === 2) {
                const hlit = readBits(5) + 257;
                const hdist = readBits(5) + 1;
                const hclen = readBits(4) + 4;

                const clLens = new Uint8Array(19);
                for (let i = 0; i < hclen; i++) {
                    clLens[INFLATE_CL_ORDER[i]] = readBits(3);
                }
                const clTree = buildHuffmanTable(clLens, 19);

                const totalLens = hlit + hdist;
                const combinedLens = new Uint8Array(totalLens);
                let idx = 0;
                while (idx < totalLens) {
                    const sym = decodeSymbol(clTree);
                    if (sym < 16) {
                        combinedLens[idx++] = sym;
                    } else if (sym === 16) {
                        if (idx === 0) throw new Error('Repeat code 16 di awal tabel KMZ.');
                        const rep = 3 + readBits(2);
                        const prev = combinedLens[idx - 1];
                        for (let r = 0; r < rep && idx < totalLens; r++) combinedLens[idx++] = prev;
                    } else if (sym === 17) {
                        const rep = 3 + readBits(3);
                        for (let r = 0; r < rep && idx < totalLens; r++) combinedLens[idx++] = 0;
                    } else if (sym === 18) {
                        const rep = 11 + readBits(7);
                        for (let r = 0; r < rep && idx < totalLens; r++) combinedLens[idx++] = 0;
                    }
                }
                litTree = buildHuffmanTable(combinedLens.subarray(0, hlit), hlit);
                distTree = buildHuffmanTable(combinedLens.subarray(hlit), hdist);
            }

            while (true) {
                const sym = decodeSymbol(litTree);
                if (sym < 256) {
                    ensureOutCapacity(1);
                    out[outLen++] = sym;
                } else if (sym === 256) {
                    break;
                } else {
                    const lenIdx = sym - 257;
                    if (lenIdx >= INFLATE_LEN_BASE.length) throw new Error('Length symbol KMZ tidak valid.');
                    const length = INFLATE_LEN_BASE[lenIdx] + readBits(INFLATE_LEN_EXTRA[lenIdx]);

                    const distSym = decodeSymbol(distTree);
                    if (distSym >= INFLATE_DIST_BASE.length) throw new Error('Distance symbol KMZ tidak valid.');
                    const dist = INFLATE_DIST_BASE[distSym] + readBits(INFLATE_DIST_EXTRA[distSym]);

                    if (dist > outLen) throw new Error('Back-reference melebihi buffer output KMZ.');
                    ensureOutCapacity(length);
                    for (let k = 0; k < length; k++) {
                        out[outLen] = out[outLen - dist];
                        outLen++;
                    }
                }
            }
        } else {
            throw new Error('Tipe blok DEFLATE tidak valid dalam KMZ.');
        }
    } while (!bfinal);

    return out.subarray(0, outLen);
}

async function decompressDeflateRaw(compressedBytes) {
    if (typeof DecompressionStream !== 'undefined') {
        try {
            const ds = new DecompressionStream('deflate-raw');
            const writer = ds.writable.getWriter();
            const writePromise = writer.write(compressedBytes).then(() => writer.close());
            const response = new Response(ds.readable);
            const buf = await response.arrayBuffer();
            await writePromise;
            return new Uint8Array(buf);
        } catch (err) {
            // Fallback ke pure-JS inflate jika browser/WebView tidak mendukung deflate-raw
            return inflateRawSync(compressedBytes);
        }
    }
    return inflateRawSync(compressedBytes);
}

// --- 2. ZIP / KMZ READER ---
function findZipEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const entries = [];

    // Cari End of Central Directory (EOCD: 0x06054b50) dari belakang
    let eocdOffset = -1;
    const minSearch = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minSearch; i--) {
        if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
            eocdOffset = i;
            break;
        }
    }

    const decoder = new TextDecoder('utf-8');

    if (eocdOffset !== -1) {
        const totalEntries = view.getUint16(eocdOffset + 10, true);
        const cdOffset = view.getUint32(eocdOffset + 16, true);
        let ptr = cdOffset;

        for (let i = 0; i < totalEntries && ptr + 46 <= bytes.length; i++) {
            const sig = view.getUint32(ptr, true);
            if (sig !== 0x02014b50) break;

            const method = view.getUint16(ptr + 10, true);
            const compSize = view.getUint32(ptr + 20, true);
            const uncompSize = view.getUint32(ptr + 24, true);
            const nameLen = view.getUint16(ptr + 28, true);
            const extraLen = view.getUint16(ptr + 30, true);
            const commentLen = view.getUint16(ptr + 32, true);
            const localHeaderOffset = view.getUint32(ptr + 42, true);

            const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
            ptr += 46 + nameLen + extraLen + commentLen;

            if (localHeaderOffset + 30 <= bytes.length && view.getUint32(localHeaderOffset, true) === 0x04034b50) {
                const lNameLen = view.getUint16(localHeaderOffset + 26, true);
                const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
                const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
                const dataEnd = Math.min(bytes.length, dataStart + compSize);
                entries.push({
                    name,
                    method,
                    compSize,
                    uncompSize,
                    data: bytes.subarray(dataStart, dataEnd)
                });
            }
        }
    }

    // Fallback scan Local File Headers jika Central Directory gagal
    if (entries.length === 0) {
        let ptr = 0;
        while (ptr + 30 <= bytes.length) {
            if (view.getUint32(ptr, true) !== 0x04034b50) break;
            const method = view.getUint16(ptr + 8, true);
            const compSize = view.getUint32(ptr + 18, true);
            const uncompSize = view.getUint32(ptr + 22, true);
            const nameLen = view.getUint16(ptr + 26, true);
            const extraLen = view.getUint16(ptr + 28, true);
            const name = decoder.decode(bytes.subarray(ptr + 30, ptr + 30 + nameLen));
            const dataStart = ptr + 30 + nameLen + extraLen;
            const dataEnd = Math.min(bytes.length, dataStart + compSize);
            entries.push({ name, method, compSize, uncompSize, data: bytes.subarray(dataStart, dataEnd) });
            if (compSize === 0 && method === 8) break;
            ptr = dataEnd;
        }
    }

    return entries;
}

async function extractKmlFromArrayBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;

    if (!isZip) {
        // Coba baca sebagai KML XML langsung
        return new TextDecoder('utf-8').decode(bytes);
    }

    const entries = findZipEntries(bytes);
    const kmlEntries = entries.filter(e => e.name && e.name.toLowerCase().endsWith('.kml'));
    if (kmlEntries.length === 0) {
        throw new Error('Tidak ditemukan file .kml di dalam arsip KMZ ini.');
    }

    // Prioritaskan doc.kml di root
    const target = kmlEntries.find(e => e.name.toLowerCase() === 'doc.kml')
        || kmlEntries.find(e => e.name.toLowerCase().endsWith('/doc.kml'))
        || kmlEntries[0];

    let rawKmlBytes;
    if (target.method === 0) {
        rawKmlBytes = target.data;
    } else if (target.method === 8) {
        rawKmlBytes = await decompressDeflateRaw(target.data);
    } else {
        throw new Error(`Metode kompresi ZIP (${target.method}) tidak didukung.`);
    }

    return new TextDecoder('utf-8').decode(rawKmlBytes);
}

// --- 3. PARSER KML & DETEKSI OTOMATIS NODE / JALUR FO ---
function cleanKmlText(str) {
    if (!str) return '';
    return String(str)
        .replace(/\u00A0/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripSimpleHtml(html) {
    if (!html) return '';
    return String(html)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\u00A0/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function kmlColorToHex(kmlColor) {
    if (!kmlColor) return null;
    const clean = String(kmlColor).trim().replace('#', '');
    if (clean.length === 8) {
        // KML format: AABBGGRR -> CSS #RRGGBB
        const rr = clean.slice(6, 8);
        const gg = clean.slice(4, 6);
        const bb = clean.slice(2, 4);
        return `#${rr}${gg}${bb}`.toUpperCase();
    }
    if (clean.length === 6) {
        return `#${clean}`.toUpperCase();
    }
    return null;
}

function extractColorFromStyleUrl(styleUrl) {
    if (!styleUrl) return null;
    // Contoh Google My Maps: #line-009D57-4681-nodesc atau #icon-960-DB4436-nodesc
    const m = String(styleUrl).match(/-(?:[0-9]{3,4}-)?([0-9A-Fa-f]{6})(?:-|$)/);
    if (m) return `#${m[1].toUpperCase()}`;
    return null;
}

function parseCoordinatesText(coordText) {
    if (!coordText) return [];
    const tokens = String(coordText).trim().split(/\s+/);
    const pts = [];
    for (const tok of tokens) {
        if (!tok) continue;
        const parts = tok.split(',');
        if (parts.length < 2) continue;
        const lng = parseFloat(parts[0]);
        const lat = parseFloat(parts[1]);
        if (!isNaN(lat) && !isNaN(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
            pts.push([lat, lng]);
        }
    }
    return pts;
}

function detectNodeTypeFromKml(name, desc, folderName) {
    const text = `${name || ''} ${desc || ''} ${folderName || ''}`.toLowerCase();
    if (/\bolt\b|sentral|headend/.test(text)) return 'OLT';
    if (/closure|\bjb\b|\bjc\b|joint/.test(text)) return 'Closure';
    if (/handhole|\bhh\b|manhole|\bmh\b/.test(text)) return 'Handhole';
    if (/\bodc\b|cabinet/.test(text)) return 'ODC';
    if (/\bodp\b|splitter/.test(text)) return 'ODP';
    if (/\btiang\b|\bpole\b/.test(text)) return 'Tiang';
    if (/\bpop\b|apjii|cyber|\bidc\b/.test(text)) return 'POP';
    return 'Gedung';
}

function computeDistanceMeters(lat1, lon1, lat2, lon2) {
    if (typeof calculateHaversineDistance === 'function') {
        return calculateHaversineDistance(lat1, lon1, lat2, lon2);
    }
    const R = 6371e3;
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad;
    const dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * rad) * Math.cos(lat2 * rad) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computePolylineMeters(pts) {
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        total += computeDistanceMeters(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    }
    return total;
}

function parseKmlXmlDocument(kmlText) {
    const parser = new DOMParser();
    let doc = parser.parseFromString(kmlText, 'text/xml');

    // Jika ada stray '&' yang bikin XML parser error, coba sanitasi ringan lalu parse ulang
    if (doc.querySelector('parsererror')) {
        const sanitized = kmlText.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');
        doc = parser.parseFromString(sanitized, 'text/xml');
    }

    if (doc.querySelector('parsererror')) {
        throw new Error('Format XML KML tidak dapat dibaca atau rusak.');
    }

    // 1. Kumpulkan Style & StyleMap
    const styles = {};
    doc.querySelectorAll('Style[id]').forEach(st => {
        const id = '#' + st.getAttribute('id');
        const lineColorEl = st.querySelector('LineStyle > color');
        const iconColorEl = st.querySelector('IconStyle > color');
        styles[id] = {
            lineColor: lineColorEl ? kmlColorToHex(lineColorEl.textContent) : null,
            iconColor: iconColorEl ? kmlColorToHex(iconColorEl.textContent) : null
        };
    });

    const styleMaps = {};
    doc.querySelectorAll('StyleMap[id]').forEach(sm => {
        const id = '#' + sm.getAttribute('id');
        const pairs = sm.querySelectorAll('Pair');
        let normalRef = null;
        pairs.forEach(p => {
            const key = p.querySelector('key')?.textContent?.trim();
            const ref = p.querySelector('styleUrl')?.textContent?.trim();
            if (key === 'normal' && ref) normalRef = ref;
            else if (!normalRef && ref) normalRef = ref;
        });
        if (normalRef) styleMaps[id] = normalRef;
    });

    function resolveColor(styleUrl, type) {
        if (!styleUrl) return null;
        const ref = styleMaps[styleUrl] || styleUrl;
        const def = styles[ref];
        if (def) {
            if (type === 'line' && def.lineColor) return def.lineColor;
            if (type === 'point' && def.iconColor) return def.iconColor;
        }
        return extractColorFromStyleUrl(styleUrl);
    }

    // Ambil nama dokumen utama
    const docNameEl = doc.querySelector('Document > name') || doc.querySelector('kml > Document > name');
    const docTitle = cleanKmlText(docNameEl ? docNameEl.textContent : '') || 'Import Peta KMZ/KML';

    const parsedNodes = [];
    const parsedCables = [];

    function getDirectChildText(el, tagName) {
        if (!el || !el.childNodes) return '';
        const target = tagName.toLowerCase();
        for (let i = 0; i < el.childNodes.length; i++) {
            const node = el.childNodes[i];
            if (node.nodeType === 1 && node.tagName && node.tagName.toLowerCase() === target) {
                return node.textContent;
            }
        }
        return '';
    }

    function walkContainer(container, folderName) {
        if (!container || !container.childNodes) return;
        for (let i = 0; i < container.childNodes.length; i++) {
            const child = container.childNodes[i];
            if (child.nodeType !== 1 || !child.tagName) continue;
            const tag = child.tagName.toLowerCase();

            if (tag === 'folder' || tag === 'document') {
                const subName = cleanKmlText(getDirectChildText(child, 'name'));
                const nextFolder = (subName && subName.toLowerCase() !== 'untitled layer') ? subName : folderName;
                walkContainer(child, nextFolder);
            } else if (tag === 'placemark') {
                const rawName = cleanKmlText(getDirectChildText(child, 'name')) || 'Tanpa Nama';
                const rawDesc = stripSimpleHtml(getDirectChildText(child, 'description'));
                const styleUrl = cleanKmlText(getDirectChildText(child, 'styleUrl'));

                // Tangani Point langsung atau di dalam MultiGeometry
                const pointEls = child.querySelectorAll('Point');
                const lineEls = child.querySelectorAll('LineString');

                pointEls.forEach((ptEl, pIdx) => {
                    const coordEl = ptEl.querySelector('coordinates');
                    const coords = parseCoordinatesText(coordEl ? coordEl.textContent : '');
                    if (coords.length > 0) {
                        const [lat, lng] = coords[0];
                        const pName = pointEls.length > 1 ? `${rawName} (${pIdx + 1})` : rawName;
                        const detectedType = detectNodeTypeFromKml(pName, rawDesc, folderName);
                        const iconColor = resolveColor(styleUrl, 'point');
                        parsedNodes.push({
                            name: pName,
                            type: detectedType,
                            lat,
                            lng,
                            note: folderName || 'Import KMZ',
                            description: rawDesc || '',
                            kmlColor: iconColor
                        });
                    }
                });

                lineEls.forEach((lnEl, lIdx) => {
                    const coordEl = lnEl.querySelector('coordinates');
                    const rawPts = parseCoordinatesText(coordEl ? coordEl.textContent : '');
                    // Hapus titik duplikat berurutan < 0.3m
                    const pts = [];
                    for (const p of rawPts) {
                        if (pts.length === 0 || computeDistanceMeters(pts[pts.length - 1][0], pts[pts.length - 1][1], p[0], p[1]) > 0.3) {
                            pts.push(p);
                        }
                    }
                    if (pts.length >= 2) {
                        const cName = lineEls.length > 1 ? `${rawName} (Segmen ${lIdx + 1})` : rawName;
                        const lineColor = resolveColor(styleUrl, 'line');
                        parsedCables.push({
                            name: cName,
                            points: pts,
                            description: rawDesc || (folderName ? `Layer: ${folderName}` : ''),
                            folderName: folderName || '',
                            kmlColor: lineColor
                        });
                    }
                });
            }
        }
    }

    const rootDoc = doc.querySelector('Document') || doc.documentElement;
    walkContainer(rootDoc, '');

    return {
        docTitle,
        nodes: parsedNodes,
        cables: parsedCables
    };
}

function readFileAsArrayBufferCompat(file) {
    if (file && typeof file.arrayBuffer === 'function') {
        return file.arrayBuffer();
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Gagal membaca file dari perangkat.'));
        reader.readAsArrayBuffer(file);
    });
}

// --- 4. UI TRIGGER & MODAL PREVIEW IMPORT KMZ/KML ---
async function handleKmzFileSelect(event) {
    const input = event.target;
    const file = input && input.files ? input.files[0] : null;
    if (!file) return;

    if (typeof hasWritePermission === 'function' && !hasWritePermission()) {
        alert('Akses Ditolak: Diperlukan hak akses Admin atau Super Admin untuk mengimport file KMZ/KML.');
        input.value = '';
        return;
    }

    try {
        if (typeof showToast === 'function') {
            showToast('⏳ Membaca file KMZ/KML...', 2000);
        }

        const buffer = await readFileAsArrayBufferCompat(file);
        const kmlText = await extractKmlFromArrayBuffer(buffer);
        const parsed = parseKmlXmlDocument(kmlText);

        if (parsed.nodes.length === 0 && parsed.cables.length === 0) {
            alert('File KMZ/KML tidak berisi titik (Point) maupun jalur (LineString) yang valid.');
            input.value = '';
            return;
        }

        pendingKmzImportData = {
            fileName: file.name,
            ...parsed
        };

        openKmzImportModal(pendingKmzImportData);
    } catch (err) {
        console.error('[KMZ Import Error]', err);
        alert(`Gagal membaca file KMZ/KML: ${err.message || 'Format file tidak didukung.'}`);
    } finally {
        input.value = '';
    }
}

function triggerKmzImportPicker() {
    if (typeof hasWritePermission === 'function' && !hasWritePermission()) {
        alert('Akses Ditolak: Masuk sebagai Admin atau Super Admin untuk mengimport file KMZ/KML.');
        return;
    }
    const input = document.getElementById('kmz-import-file-input');
    if (input) input.click();
}

function openKmzImportModal(data) {
    const modal = document.getElementById('modal-import-kmz');
    if (!data) return;
    pendingKmzImportData = data;
    if (!modal) return;

    const titleEl = document.getElementById('kmz-preview-doc-title');
    const fileEl = document.getElementById('kmz-preview-filename');
    const nodeCountEl = document.getElementById('kmz-preview-nodes-count');
    const cableCountEl = document.getElementById('kmz-preview-cables-count');
    const sampleListEl = document.getElementById('kmz-preview-samples');

    if (titleEl) titleEl.innerText = data.docTitle || data.fileName;
    if (fileEl) fileEl.innerText = data.fileName;
    if (nodeCountEl) nodeCountEl.innerText = data.nodes.length;
    if (cableCountEl) cableCountEl.innerText = data.cables.length;

    if (sampleListEl) {
        const sampleCables = data.cables.slice(0, 4).map(c => c.name);
        const sampleNodes = data.nodes.slice(0, 4).map(n => n.name);
        sampleListEl.innerHTML = `
            ${sampleCables.length > 0 ? `<div><b class="text-emerald-400">Contoh Jalur:</b> ${sampleCables.map(s => escapeHtml(s)).join(', ')}${data.cables.length > 4 ? `, +${data.cables.length - 4} lainnya` : ''}</div>` : ''}
            ${sampleNodes.length > 0 ? `<div class="mt-1"><b class="text-blue-400">Contoh Titik:</b> ${sampleNodes.map(s => escapeHtml(s)).join(', ')}${data.nodes.length > 4 ? `, +${data.nodes.length - 4} lainnya` : ''}</div>` : ''}
        `;
    }

    modal.classList.remove('hidden');
}

function closeKmzImportModal() {
    const modal = document.getElementById('modal-import-kmz');
    if (modal) modal.classList.add('hidden');
    pendingKmzImportData = null;
}

function normalizeDisplayColorFromKml(kmlHex, fallbackColor) {
    if (!kmlHex) return fallbackColor;
    const upper = kmlHex.toUpperCase();
    // Warna hitam murni sulit terlihat di peta satelit gelap, ubah ke Amber terang agar jelas
    if (upper === '#000000' || upper === '#111111') return '#f59e0b';
    return kmlHex;
}

function inferCoreSpecFromCable(kmlCable, defaultSpec) {
    if (defaultSpec && defaultSpec !== 'AUTO') return defaultSpec;
    const nameLower = (kmlCable.name || '').toLowerCase();
    const colorUpper = (kmlCable.kmlColor || '').toUpperCase();
    if (nameLower.includes('backbone') || colorUpper === '#DB4436') {
        return '48 Core|#DB4436';
    }
    if (colorUpper === '#009D57') {
        return '24 Core|#10b981';
    }
    if (colorUpper === '#3F5BA9') {
        return '24 Core|#2563eb';
    }
    return '24 Core|#2563eb';
}

function executeKmzImport() {
    if (!pendingKmzImportData) return;
    if (typeof hasWritePermission === 'function' && !hasWritePermission()) {
        alert('Akses Ditolak: Hanya Admin atau Super Admin yang dapat mengimport data.');
        closeKmzImportModal();
        return;
    }

    const modeEl = document.querySelector('input[name="kmz-import-mode"]:checked');
    const importMode = modeEl ? modeEl.value : 'merge'; // 'merge' | 'replace'
    const defaultCoreVal = document.getElementById('kmz-default-core')?.value || '24 Core|#2563eb';
    const slackPercent = parseFloat(document.getElementById('kmz-default-slack')?.value) || 10;
    const colorMode = document.getElementById('kmz-color-mode')?.value || 'kml';
    const autoSnap = document.getElementById('kmz-auto-snap')?.checked !== false;

    if (importMode === 'replace') {
        const existingTotal = (nodes ? nodes.length : 0) + (cables ? cables.length : 0);
        if (existingTotal > 0 && !confirm(`Mode "Ganti Semua Data" akan menghapus ${nodes.length} titik dan ${cables.length} jalur yang ada saat ini lalu menggantinya dengan isi file KMZ.\n\nLanjutkan?`)) {
            return;
        }
        if (typeof finishEditingCableRoute === 'function') finishEditingCableRoute(false);
        if (typeof nodeMarkers !== 'undefined') {
            Object.values(nodeMarkers).forEach(m => { try { map.removeLayer(m); } catch (e) {} });
            nodeMarkers = {};
        }
        if (typeof cablePolylines !== 'undefined') {
            Object.values(cablePolylines).forEach(p => { try { map.removeLayer(p); } catch (e) {} });
            cablePolylines = {};
        }
        if (typeof cableStreamPolylines !== 'undefined') {
            Object.values(cableStreamPolylines).forEach(p => { try { map.removeLayer(p); } catch (e) {} });
            cableStreamPolylines = {};
        }
        nodes = [];
        cables = [];
    }

    const data = pendingKmzImportData;
    const nowBase = Date.now();
    let addedNodes = 0;
    let skippedNodes = 0;
    let addedCables = 0;
    let skippedCables = 0;

    // 1. Import Titik (Nodes)
    data.nodes.forEach((kn, idx) => {
        const normName = kn.name.toLowerCase().trim();
        const isDuplicate = nodes.some(en => {
            const sameName = (en.name || '').toLowerCase().trim() === normName;
            const dist = computeDistanceMeters(en.lat, en.lng, kn.lat, kn.lng);
            return (sameName && dist < 35) || dist < 1.5;
        });

        if (isDuplicate) {
            skippedNodes++;
            return;
        }

        const newNode = {
            id: `node_${nowBase}_${idx}_${Math.random().toString(36).substr(2, 4)}`,
            name: kn.name,
            type: kn.type || 'Gedung',
            note: kn.note || 'Import KMZ',
            description: kn.description || '',
            photos: [],
            lat: kn.lat,
            lng: kn.lng
        };
        nodes.push(newNode);
        addedNodes++;
    });

    // Helper cari node terdekat dalam radius tertentu (untuk auto-connect gedung awal & akhir)
    function findClosestPoolNode(lat, lng, maxDistMeters) {
        let best = null;
        let minD = Infinity;
        for (const n of nodes) {
            const d = computeDistanceMeters(lat, lng, n.lat, n.lng);
            if (d <= maxDistMeters && d < minD) {
                minD = d;
                best = { node: n, dist: d };
            }
        }
        return best;
    }

    // 2. Import Jalur Kabel FO (Cables)
    data.cables.forEach((kc, idx) => {
        const pts = kc.points.map(p => [p[0], p[1]]);
        const normName = kc.name.toLowerCase().trim();

        const isDuplicate = cables.some(ec => {
            if ((ec.name || '').toLowerCase().trim() !== normName) return false;
            if (!ec.points || ec.points.length === 0) return false;
            const dStart = computeDistanceMeters(ec.points[0][0], ec.points[0][1], pts[0][0], pts[0][1]);
            const dEnd = computeDistanceMeters(
                ec.points[ec.points.length - 1][0], ec.points[ec.points.length - 1][1],
                pts[pts.length - 1][0], pts[pts.length - 1][1]
            );
            return dStart < 25 && dEnd < 25;
        });

        if (isDuplicate) {
            skippedCables++;
            return;
        }

        let fromBuilding = '';
        let toBuilding = '';

        if (autoSnap && nodes.length > 0) {
            const startMatch = findClosestPoolNode(pts[0][0], pts[0][1], 65);
            const endIdx = pts.length - 1;
            const endMatch = findClosestPoolNode(pts[endIdx][0], pts[endIdx][1], 65);

            if (startMatch && endMatch && startMatch.node.id === endMatch.node.id) {
                // Jika kabel pendek dan kedua ujung dekat gedung yang sama, tempelkan ke ujung yang paling dekat saja
                if (startMatch.dist <= endMatch.dist) {
                    pts[0] = [startMatch.node.lat, startMatch.node.lng];
                    fromBuilding = startMatch.node.name;
                } else {
                    pts[endIdx] = [endMatch.node.lat, endMatch.node.lng];
                    toBuilding = endMatch.node.name;
                }
            } else {
                if (startMatch) {
                    pts[0] = [startMatch.node.lat, startMatch.node.lng];
                    fromBuilding = startMatch.node.name;
                }
                if (endMatch) {
                    pts[endIdx] = [endMatch.node.lat, endMatch.node.lng];
                    toBuilding = endMatch.node.name;
                }
            }
        }

        const specAndColor = inferCoreSpecFromCable(kc, defaultCoreVal).split('|');
        const coreSpec = specAndColor[0] || '24 Core';
        const fallbackColor = specAndColor[1] || '#2563eb';
        const cableColor = (colorMode === 'kml' && kc.kmlColor)
            ? normalizeDisplayColorFromKml(kc.kmlColor, fallbackColor)
            : fallbackColor;

        const rawDist = Math.round(computePolylineMeters(pts));
        const totalDist = Math.round(rawDist * (1 + slackPercent / 100));

        const newCable = {
            id: `cable_${nowBase}_${idx}_${Math.random().toString(36).substr(2, 4)}`,
            name: kc.name,
            fromBuilding,
            toBuilding,
            powerSource: (fromBuilding || toBuilding) ? 'Tanpa Power Aktif (Pasif)' : '',
            powerNotes: '',
            coreSpec,
            color: cableColor,
            slackPercent,
            description: kc.description || `Diimport dari ${data.fileName}`,
            photos: [],
            rawDistance: rawDist,
            totalDistance: totalDist,
            points: pts
        };

        cables.push(newCable);
        addedCables++;
    });

    // 3. Render ke Peta, Sinkronkan & Sesuaikan Kamera
    if (typeof window.setNetworkData === 'function') {
        window.setNetworkData(nodes, cables, null, true);
    } else {
        nodes.forEach(renderNodeMarker);
        cables.forEach(renderCablePolyline);
    }

    if (typeof logActivity === 'function') {
        logActivity(
            'cable_create',
            `Import KMZ/KML: ${data.fileName}`,
            `Mode: ${importMode === 'replace' ? 'Ganti Semua' : 'Gabung'} • +${addedNodes} Titik & +${addedCables} Jalur FO`
        );
    }

    if (typeof saveAndRefresh === 'function') {
        saveAndRefresh();
    }

    closeKmzImportModal();

    // Pindah otomatis ke peta di HP agar hasil import langsung terlihat jelas
    if (typeof showMobilePanel === 'function' && window.innerWidth < 768) {
        showMobilePanel('map');
    } else if (typeof switchTab === 'function') {
        switchTab('tab-list');
    }

    if (typeof showToast === 'function') {
        const skipInfo = (skippedNodes + skippedCables) > 0
            ? ` (${skippedNodes + skippedCables} duplikat dilewati)`
            : '';
        showToast(`✅ Import KMZ sukses! +${addedNodes} titik & +${addedCables} jalur FO${skipInfo}.`, 4500);
    }
}

if (typeof window !== 'undefined') {
    window.handleKmzFileSelect = handleKmzFileSelect;
    window.triggerKmzImportPicker = triggerKmzImportPicker;
    window.openKmzImportModal = openKmzImportModal;
    window.closeKmzImportModal = closeKmzImportModal;
    window.executeKmzImport = executeKmzImport;
    window.extractKmlFromArrayBuffer = extractKmlFromArrayBuffer;
    window.parseKmlXmlDocument = parseKmlXmlDocument;
    window.inflateRawSync = inflateRawSync;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        inflateRawSync,
        findZipEntries,
        extractKmlFromArrayBuffer,
        kmlColorToHex,
        extractColorFromStyleUrl,
        detectNodeTypeFromKml,
        cleanKmlText
    };
}

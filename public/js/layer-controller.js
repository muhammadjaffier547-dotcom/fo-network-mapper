/**
 * FO Network Mapper - Floating Layer Controller Module
 * Panel pengelola Layer Aktif, Filter Peta Real-Time, dan Legend GIS
 * Terintegrasi penuh dengan Leaflet markers, polylines, tile layers, Aliran Cahaya, & OTDR.
 */

const LAYER_STORAGE_KEY = 'fo_layer_controller_v1';

const BASEMAP_DEFINITIONS = [
    { id: 'googleHybrid', label: 'Google Maps Satelit (Hybrid)', shortLabel: 'Satelit Hybrid', icon: 'fa-satellite' },
    { id: 'googleStreets', label: 'Google Maps Jalan (Street)', shortLabel: 'Google Streets', icon: 'fa-map' },
    { id: 'esriSatellite', label: 'Esri Satelit (Alternatif)', shortLabel: 'Esri Imagery', icon: 'fa-globe' },
    { id: 'osmLayer', label: 'OpenStreetMap', shortLabel: 'OpenStreetMap', icon: 'fa-road' }
];

const OVERLAY_CATEGORIES = [
    {
        id: 'infrastructure',
        label: 'Infrastruktur FO',
        icon: 'fa-network-wired',
        items: [
            { id: 'cables', label: 'Jalur Fiber Optic', icon: 'fa-route', iconColor: '#38bdf8' },
            { id: 'cableFlow', label: 'Aliran Cahaya Kabel', icon: 'fa-bolt', iconColor: '#67e8f9' },
            { id: 'buildings', label: 'Gedung Pelanggan', icon: 'fa-building', iconColor: '#0ea5e9' },
            { id: 'networkNodes', label: 'Titik Koneksi & Perangkat', icon: 'fa-circle-nodes', iconColor: '#ec4899' },
            { id: 'selectedHighlight', label: 'Jalur / Titik Terpilih', icon: 'fa-crosshairs', iconColor: '#f59e0b' },
            { id: 'otdrFault', label: 'Titik Gangguan OTDR', icon: 'fa-triangle-exclamation', iconColor: '#ef4444' }
        ]
    },
    {
        id: 'info',
        label: 'Informasi Pendukung',
        icon: 'fa-circle-info',
        items: [
            { id: 'buildingLabels', label: 'Label Nama Gedung & Titik', icon: 'fa-tag', iconColor: '#93c5fd' },
            { id: 'cableLengthLabels', label: 'Label Jarak Jalur (m / km)', icon: 'fa-ruler-horizontal', iconColor: '#34d399' },
            { id: 'photoMarkers', label: 'Penanda Dokumentasi Foto', icon: 'fa-camera', iconColor: '#fbbf24' }
        ]
    }
];

function getDefaultLayerState() {
    const flowDefault = (typeof isCableFlowActive !== 'undefined') ? !!isCableFlowActive : true;
    return {
        isOpen: null, // null = otomatis terbuka di desktop (>= 1024px), tertutup di HP
        activeTab: 'active', // 'active' | 'filters' | 'legend'
        searchQuery: '',
        selectedExpanded: false,
        compactMode: false,
        baseMap: 'googleHybrid',
        collapsedCategories: {
            infrastructure: false,
            info: false,
            basemap: false
        },
        layers: {
            cables: true,
            cableFlow: flowDefault,
            buildings: true,
            networkNodes: true,
            selectedHighlight: true,
            otdrFault: true,
            buildingLabels: false,
            cableLengthLabels: false,
            photoMarkers: false
        }
    };
}

function getDefaultFilterState() {
    return {
        keyword: '',
        nodeTypes: [], // kosong = semua jenis titik aktif
        coreSpecs: [], // kosong = semua kapasitas core aktif
        connectionStatus: 'ALL', // 'ALL' | 'CONNECTED' | 'UNCONNECTED'
        powerSource: 'ALL', // 'ALL' | 'Power dari Gedung Asal' | 'Tanpa Power Aktif (Pasif)' | 'EMPTY'
        onlyWithDocs: false
    };
}

function loadPersistedLayerState() {
    const def = getDefaultLayerState();
    try {
        const raw = localStorage.getItem(LAYER_STORAGE_KEY);
        if (!raw) return def;
        const parsed = JSON.parse(raw);
        return {
            ...def,
            ...parsed,
            collapsedCategories: { ...def.collapsedCategories, ...(parsed.collapsedCategories || {}) },
            layers: { ...def.layers, ...(parsed.layers || {}) }
        };
    } catch (e) {
        return def;
    }
}

let layerControllerState = loadPersistedLayerState();
let appliedMapFilters = getDefaultFilterState();
let draftMapFilters = getDefaultFilterState();
let selectedMapObject = null; // { kind: 'node' | 'cable', id: string }
let selectionHighlightGroup = null;
let lastActiveBaseMapId = 'googleHybrid';

function persistLayerState() {
    try {
        const toSave = {
            isOpen: layerControllerState.isOpen,
            activeTab: layerControllerState.activeTab,
            selectedExpanded: layerControllerState.selectedExpanded,
            compactMode: layerControllerState.compactMode,
            baseMap: layerControllerState.baseMap,
            collapsedCategories: layerControllerState.collapsedCategories,
            layers: layerControllerState.layers
        };
        localStorage.setItem(LAYER_STORAGE_KEY, JSON.stringify(toSave));
    } catch (e) {}
}

function isLayerPanelOpen() {
    if (layerControllerState.isOpen === null) {
        return typeof window !== 'undefined' ? window.innerWidth >= 1024 : true;
    }
    return !!layerControllerState.isOpen;
}

function toggleLayerController(forceState = null) {
    const nextOpen = (forceState !== null) ? !!forceState : !isLayerPanelOpen();
    layerControllerState.isOpen = nextOpen;
    persistLayerState();
    syncLayerControllerPanelVisibility();
}

function openLayerController(tabName = null) {
    if (tabName) {
        layerControllerState.activeTab = tabName;
    }
    toggleLayerController(true);
    if (tabName) renderLayerController();
}

function closeLayerController() {
    toggleLayerController(false);
}

function toggleLayerCompactMode() {
    layerControllerState.compactMode = !layerControllerState.compactMode;
    persistLayerState();
    renderLayerController();
    if (typeof showToast === 'function') {
        showToast(layerControllerState.compactMode ? 'Tampilan Layer Controller: Mode Ringkas' : 'Tampilan Layer Controller: Mode Standar');
    }
}

function syncLayerControllerPanelVisibility() {
    const panel = document.getElementById('layer-controller-panel');
    const openBtn = document.getElementById('btn-open-layer-controller');
    const mobBackdrop = document.getElementById('layer-controller-mobile-backdrop');
    const isOpen = isLayerPanelOpen();

    if (panel) {
        if (isOpen) {
            panel.classList.remove('hidden');
            panel.classList.add('flex');
        } else {
            panel.classList.add('hidden');
            panel.classList.remove('flex');
        }
        if (layerControllerState.compactMode) {
            panel.classList.add('lc-compact');
        } else {
            panel.classList.remove('lc-compact');
        }
    }

    if (mobBackdrop) {
        if (isOpen && window.innerWidth < 768) {
            mobBackdrop.classList.remove('hidden');
        } else {
            mobBackdrop.classList.add('hidden');
        }
    }

    if (openBtn) {
        if (isOpen) {
            openBtn.classList.add('bg-blue-600', 'text-white', 'border-blue-400');
            openBtn.classList.remove('bg-slate-800/95', 'text-slate-200', 'border-slate-700');
        } else {
            openBtn.classList.remove('bg-blue-600', 'text-white', 'border-blue-400');
            openBtn.classList.add('bg-slate-800/95', 'text-slate-200', 'border-slate-700');
        }
    }

    const activeCount = getActiveOverlayLayersList().length;
    const badgeEl = document.getElementById('lc-open-btn-badge');
    if (badgeEl) badgeEl.textContent = activeCount;
    if (typeof window.syncMapTopToolsBounds === 'function') {
        window.syncMapTopToolsBounds();
    }
}

function switchLayerControllerTab(tabName) {
    if (!['active', 'filters', 'legend'].includes(tabName)) return;
    layerControllerState.activeTab = tabName;
    if (tabName === 'filters') {
        draftMapFilters = JSON.parse(JSON.stringify(appliedMapFilters));
    }
    persistLayerState();
    renderLayerController();
}

function toggleLayerCategory(catId) {
    layerControllerState.collapsedCategories[catId] = !layerControllerState.collapsedCategories[catId];
    persistLayerState();
    renderLayerController();
}

function toggleSelectedLayersDropdown() {
    layerControllerState.selectedExpanded = !layerControllerState.selectedExpanded;
    persistLayerState();
    renderLayerController();
}

function onLayerSearchInput(val) {
    layerControllerState.searchQuery = val || '';
    renderLayerActiveTabContent();
}

function clearLayerSearch() {
    layerControllerState.searchQuery = '';
    const input = document.getElementById('lc-search-input');
    if (input) input.value = '';
    renderLayerActiveTabContent();
}

function getAllOverlayItemMap() {
    const mapObj = {};
    OVERLAY_CATEGORIES.forEach(cat => {
        cat.items.forEach(item => {
            mapObj[item.id] = { ...item, categoryLabel: cat.label };
        });
    });
    return mapObj;
}

function getLayerItemCount(layerId) {
    const nodeList = Array.isArray(window.nodes) ? window.nodes : [];
    const cableList = Array.isArray(window.cables) ? window.cables : [];

    switch (layerId) {
        case 'cables':
        case 'cableFlow':
        case 'cableLengthLabels':
            return cableList.length;
        case 'buildings':
            return nodeList.filter(n => (n.type || 'Gedung') === 'Gedung').length;
        case 'networkNodes':
            return nodeList.filter(n => (n.type || 'Gedung') !== 'Gedung').length;
        case 'buildingLabels':
            return nodeList.length;
        case 'photoMarkers':
            return nodeList.filter(n => Array.isArray(n.photos) && n.photos.length > 0).length
                + cableList.filter(c => Array.isArray(c.photos) && c.photos.length > 0).length;
        case 'selectedHighlight':
            return selectedMapObject ? 1 : 0;
        case 'otdrFault':
            return (typeof window.otdrFaultMarker !== 'undefined' && window.otdrFaultMarker) ? 1 : 0;
        default:
            return 0;
    }
}

function getActiveOverlayLayersList() {
    const active = [];
    OVERLAY_CATEGORIES.forEach(cat => {
        cat.items.forEach(item => {
            if (layerControllerState.layers[item.id]) {
                active.push({ ...item, categoryLabel: cat.label });
            }
        });
    });
    return active;
}

function toggleLayerItem(layerId, explicitState = null) {
    const nextVal = (explicitState !== null) ? !!explicitState : !layerControllerState.layers[layerId];
    layerControllerState.layers[layerId] = nextVal;

    // Sinkronisasi dua arah dengan tombol global Aliran Cahaya
    if (layerId === 'cableFlow') {
        if (typeof window.setCableFlowState === 'function') {
            window.setCableFlowState(nextVal);
        } else if (typeof window.applyCableFlowState === 'function') {
            window.applyCableFlowState();
        }
    }

    persistLayerState();
    applyMapLayerVisibility();
    renderLayerController();
}

function selectBaseMapLayer(baseMapId) {
    const leafletMap = window.map;
    const baseLayers = window.foBaseTileLayers || {};
    if (!leafletMap || !baseLayers[baseMapId]) return;

    Object.keys(baseLayers).forEach(key => {
        const layer = baseLayers[key];
        if (key !== baseMapId && layer && leafletMap.hasLayer(layer)) {
            leafletMap.removeLayer(layer);
        }
    });

    if (!leafletMap.hasLayer(baseLayers[baseMapId])) {
        leafletMap.addLayer(baseLayers[baseMapId]);
    }

    lastActiveBaseMapId = baseMapId;
    layerControllerState.baseMap = baseMapId;
    persistLayerState();
    renderLayerController();
}

function setSelectedMapObject(kind, id) {
    selectedMapObject = (kind && id) ? { kind, id } : null;
    updateSelectedHighlightOverlay();
    renderLayerCountsOnly();
}

function clearSelectedMapObject() {
    selectedMapObject = null;
    updateSelectedHighlightOverlay();
    renderLayerCountsOnly();
}

function updateSelectedHighlightOverlay() {
    const leafletMap = window.map;
    if (!leafletMap) return;

    if (selectionHighlightGroup) {
        try { leafletMap.removeLayer(selectionHighlightGroup); } catch (e) {}
        selectionHighlightGroup = null;
    }

    if (!layerControllerState.layers.selectedHighlight || !selectedMapObject) return;

    const nodeList = Array.isArray(window.nodes) ? window.nodes : [];
    const cableList = Array.isArray(window.cables) ? window.cables : [];

    if (selectedMapObject.kind === 'node') {
        const node = nodeList.find(n => n.id === selectedMapObject.id);
        if (!node || !doesNodePassFilters(node)) return;
        const isBuilding = (node.type || 'Gedung') === 'Gedung';
        if ((isBuilding && !layerControllerState.layers.buildings) || (!isBuilding && !layerControllerState.layers.networkNodes)) return;

        selectionHighlightGroup = L.layerGroup([
            L.circleMarker([node.lat, node.lng], {
                radius: 20,
                color: '#f59e0b',
                weight: 3,
                dashArray: '5, 5',
                fillColor: '#f59e0b',
                fillOpacity: 0.16,
                interactive: false
            })
        ]).addTo(leafletMap);
    } else if (selectedMapObject.kind === 'cable') {
        const cable = cableList.find(c => c.id === selectedMapObject.id);
        if (!cable || !Array.isArray(cable.points) || cable.points.length < 2) return;
        if (!layerControllerState.layers.cables || !doesCablePassFilters(cable)) return;

        selectionHighlightGroup = L.layerGroup([
            L.polyline(cable.points, {
                color: '#facc15',
                weight: 12,
                opacity: 0.45,
                interactive: false
            })
        ]).addTo(leafletMap);
        try { selectionHighlightGroup.eachLayer(l => l.bringToBack && l.bringToBack()); } catch (e) {}
    }
}

// --- FILTER MATCHING (NON-DESTRUKTIF: HANYA ATUR VISIBILITAS PETA) ---
function getActiveFilterCount(filters = appliedMapFilters) {
    let count = 0;
    if (filters.keyword && filters.keyword.trim()) count++;
    if (Array.isArray(filters.nodeTypes) && filters.nodeTypes.length > 0) count++;
    if (Array.isArray(filters.coreSpecs) && filters.coreSpecs.length > 0) count++;
    if (filters.connectionStatus && filters.connectionStatus !== 'ALL') count++;
    if (filters.powerSource && filters.powerSource !== 'ALL') count++;
    if (filters.onlyWithDocs) count++;
    return count;
}

function doesNodePassFilters(node, filters = appliedMapFilters) {
    if (!node) return false;
    const kw = (filters.keyword || '').toLowerCase().trim();
    if (kw) {
        const hay = `${node.name || ''} ${node.type || ''} ${node.note || ''} ${node.description || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
    }
    if (Array.isArray(filters.nodeTypes) && filters.nodeTypes.length > 0) {
        if (!filters.nodeTypes.includes(node.type || 'Gedung')) return false;
    }
    if (filters.onlyWithDocs) {
        const hasPhotos = Array.isArray(node.photos) && node.photos.length > 0;
        const hasSplices = Array.isArray(node.splices) && node.splices.length > 0;
        if (!hasPhotos && !hasSplices) return false;
    }
    return true;
}

function doesCablePassFilters(cable, filters = appliedMapFilters) {
    if (!cable) return false;
    const kw = (filters.keyword || '').toLowerCase().trim();
    if (kw) {
        const hay = `${cable.name || ''} ${cable.fromBuilding || ''} ${cable.toBuilding || ''} ${cable.coreSpec || ''} ${cable.powerSource || ''} ${cable.description || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
    }
    if (Array.isArray(filters.coreSpecs) && filters.coreSpecs.length > 0) {
        if (!filters.coreSpecs.includes(cable.coreSpec || '24 Core')) return false;
    }
    if (filters.connectionStatus === 'CONNECTED') {
        if (!cable.fromBuilding && !cable.toBuilding) return false;
    } else if (filters.connectionStatus === 'UNCONNECTED') {
        if (cable.fromBuilding || cable.toBuilding) return false;
    }
    if (filters.powerSource && filters.powerSource !== 'ALL') {
        const ps = (cable.powerSource || '').trim();
        if (filters.powerSource === 'EMPTY') {
            if (ps !== '') return false;
        } else if (ps !== filters.powerSource) {
            return false;
        }
    }
    if (filters.onlyWithDocs) {
        const hasPhotos = Array.isArray(cable.photos) && cable.photos.length > 0;
        const hasCoresNote = Array.isArray(cable.cores) && cable.cores.some(c => c.target || (c.status && c.status !== 'idle'));
        if (!hasPhotos && !hasCoresNote) return false;
    }
    return true;
}

function syncNodeVisualOverlays(node, marker) {
    if (!node || !marker) return;
    const labelEnabled = !!layerControllerState.layers.buildingLabels;
    const existingTooltip = marker.getTooltip ? marker.getTooltip() : null;

    if (labelEnabled) {
        const labelHtml = (typeof escapeHtml === 'function') ? escapeHtml(node.name || 'Titik') : (node.name || 'Titik');
        if (!existingTooltip || !existingTooltip.options || !existingTooltip.options.permanent) {
            marker.unbindTooltip();
            marker.bindTooltip(labelHtml, {
                permanent: true,
                direction: 'top',
                offset: [0, -15],
                className: 'fo-node-label'
            });
        }
        if (marker.openTooltip) marker.openTooltip();
    } else if (existingTooltip) {
        marker.unbindTooltip();
    }

    const hasPhoto = Array.isArray(node.photos) && node.photos.length > 0;
    const markerEl = marker.getElement ? marker.getElement() : null;
    if (markerEl) {
        const iconBox = markerEl.querySelector('.custom-marker');
        if (iconBox) {
            if (layerControllerState.layers.photoMarkers && hasPhoto) {
                iconBox.classList.add('fo-photo-badge-active');
            } else {
                iconBox.classList.remove('fo-photo-badge-active');
            }
        }
    }
}

function syncCableVisualOverlays(cable, poly) {
    if (!cable || !poly) return;
    const distEnabled = !!layerControllerState.layers.cableLengthLabels;
    const existingTooltip = poly.getTooltip ? poly.getTooltip() : null;

    if (distEnabled) {
        const distText = (typeof formatCableLength === 'function')
            ? formatCableLength(cable.totalDistance || 0)
            : `${cable.totalDistance || 0} m`;
        if (!existingTooltip) {
            poly.bindTooltip(distText, {
                permanent: true,
                direction: 'center',
                className: 'fo-cable-dist-label'
            });
        }
        if (poly.openTooltip) poly.openTooltip();
    } else if (existingTooltip) {
        poly.unbindTooltip();
    }
}

function reconcileNodeMarkerVisibility(node) {
    const leafletMap = window.map;
    const markersMap = window.nodeMarkers || {};
    const marker = node ? markersMap[node.id] : null;
    if (!leafletMap || !node || !marker) return false;

    const isBuilding = (node.type || 'Gedung') === 'Gedung';
    const layerVisible = isBuilding ? !!layerControllerState.layers.buildings : !!layerControllerState.layers.networkNodes;
    const shouldShow = layerVisible && doesNodePassFilters(node);

    if (shouldShow) {
        if (!leafletMap.hasLayer(marker)) {
            marker.addTo(leafletMap);
        }
        syncNodeVisualOverlays(node, marker);
    } else if (leafletMap.hasLayer(marker)) {
        if (marker.closePopup) marker.closePopup();
        if (marker.unbindTooltip) marker.unbindTooltip();
        leafletMap.removeLayer(marker);
    }
    return shouldShow;
}

function reconcileCableVisibility(cable, viewportBounds = null) {
    const leafletMap = window.map;
    const polylinesMap = window.cablePolylines || {};
    const streamsMap = window.cableStreamPolylines || {};
    const poly = cable ? polylinesMap[cable.id] : null;
    const streamPoly = cable ? streamsMap[cable.id] : null;
    if (!leafletMap || !cable || !poly) return false;

    const shouldShow = !!layerControllerState.layers.cables && doesCablePassFilters(cable);
    let inViewport = true;
    if (shouldShow && viewportBounds && poly.getBounds) {
        try {
            const cb = poly.getBounds();
            if (cb && cb.isValid()) inViewport = viewportBounds.intersects(cb);
        } catch (e) {}
    }
    const showFlow = shouldShow && !!layerControllerState.layers.cableFlow && inViewport;

    if (shouldShow) {
        if (!leafletMap.hasLayer(poly)) poly.addTo(leafletMap);
        syncCableVisualOverlays(cable, poly);
    } else if (leafletMap.hasLayer(poly)) {
        if (poly.closePopup) poly.closePopup();
        if (poly.unbindTooltip) poly.unbindTooltip();
        leafletMap.removeLayer(poly);
    }

    if (streamPoly) {
        if (showFlow) {
            if (!leafletMap.hasLayer(streamPoly)) streamPoly.addTo(leafletMap);
        } else if (leafletMap.hasLayer(streamPoly)) {
            leafletMap.removeLayer(streamPoly);
        }
    }
    return shouldShow;
}

function reconcileViewportStreams() {
    const leafletMap = window.map;
    const polylinesMap = window.cablePolylines || {};
    const streamsMap = window.cableStreamPolylines || {};
    const cableList = Array.isArray(window.cables) ? window.cables : [];
    if (!leafletMap || cableList.length === 0) return;

    let viewportBounds = null;
    try { viewportBounds = leafletMap.getBounds().pad(0.25); } catch (e) {}

    const baseFlowOn = !!layerControllerState.layers.cables && !!layerControllerState.layers.cableFlow;

    cableList.forEach(cable => {
        const poly = polylinesMap[cable.id];
        const streamPoly = streamsMap[cable.id];
        if (!streamPoly) return;

        if (!baseFlowOn || !poly || !leafletMap.hasLayer(poly)) {
            if (leafletMap.hasLayer(streamPoly)) leafletMap.removeLayer(streamPoly);
            return;
        }

        let inViewport = true;
        if (viewportBounds && poly.getBounds) {
            try {
                const cb = poly.getBounds();
                if (cb && cb.isValid()) inViewport = viewportBounds.intersects(cb);
            } catch (e) {}
        }

        if (inViewport) {
            if (!leafletMap.hasLayer(streamPoly)) streamPoly.addTo(leafletMap);
        } else if (leafletMap.hasLayer(streamPoly)) {
            leafletMap.removeLayer(streamPoly);
        }
    });
}

function applyMapLayerVisibility() {
    const leafletMap = window.map;
    if (!leafletMap) return;

    const nodeList = Array.isArray(window.nodes) ? window.nodes : [];
    const cableList = Array.isArray(window.cables) ? window.cables : [];
    let viewportBounds = null;
    try { viewportBounds = leafletMap.getBounds().pad(0.25); } catch (e) {}

    let visibleNodesCount = 0;
    let visibleCablesCount = 0;

    nodeList.forEach(n => {
        if (reconcileNodeMarkerVisibility(n)) visibleNodesCount++;
    });

    cableList.forEach(c => {
        if (reconcileCableVisibility(c, viewportBounds)) visibleCablesCount++;
    });

    // Titik gangguan OTDR jika aktif
    const otdrMarker = window.otdrFaultMarker;
    if (otdrMarker) {
        if (layerControllerState.layers.otdrFault) {
            if (!leafletMap.hasLayer(otdrMarker)) otdrMarker.addTo(leafletMap);
        } else if (leafletMap.hasLayer(otdrMarker)) {
            leafletMap.removeLayer(otdrMarker);
        }
    }

    updateSelectedHighlightOverlay();

    const statusEl = document.getElementById('lc-filter-visibility-status');
    if (statusEl) {
        statusEl.textContent = `Menampilkan ${visibleNodesCount}/${nodeList.length} titik & ${visibleCablesCount}/${cableList.length} jalur FO pada peta`;
    }
}

function ensureObjectVisibleOnFocus(kind, item) {
    if (!item) return;
    let changed = false;

    if (kind === 'node') {
        const isBuilding = (item.type || 'Gedung') === 'Gedung';
        const targetLayerId = isBuilding ? 'buildings' : 'networkNodes';
        if (!layerControllerState.layers[targetLayerId]) {
            layerControllerState.layers[targetLayerId] = true;
            changed = true;
        }
        if (!doesNodePassFilters(item)) {
            appliedMapFilters = getDefaultFilterState();
            draftMapFilters = getDefaultFilterState();
            changed = true;
        }
    } else if (kind === 'cable') {
        if (!layerControllerState.layers.cables) {
            layerControllerState.layers.cables = true;
            changed = true;
        }
        if (!doesCablePassFilters(item)) {
            appliedMapFilters = getDefaultFilterState();
            draftMapFilters = getDefaultFilterState();
            changed = true;
        }
    }

    setSelectedMapObject(kind, item.id);
    if (changed) {
        persistLayerState();
        applyMapLayerVisibility();
        renderLayerController();
        if (typeof showToast === 'function') {
            showToast('👁️ Layer/filter otomatis disesuaikan agar objek terpilih tampil di peta.');
        }
    }
}

// --- FILTER ACTIONS ---
function updateDraftFilterKeyword(val) {
    draftMapFilters.keyword = val || '';
}

function toggleDraftFilterNodeType(typeName) {
    const idx = draftMapFilters.nodeTypes.indexOf(typeName);
    if (idx === -1) draftMapFilters.nodeTypes.push(typeName);
    else draftMapFilters.nodeTypes.splice(idx, 1);
    renderLayerController();
}

function toggleDraftFilterCoreSpec(spec) {
    const idx = draftMapFilters.coreSpecs.indexOf(spec);
    if (idx === -1) draftMapFilters.coreSpecs.push(spec);
    else draftMapFilters.coreSpecs.splice(idx, 1);
    renderLayerController();
}

function setDraftFilterConnectionStatus(status) {
    draftMapFilters.connectionStatus = status || 'ALL';
}

function setDraftFilterPowerSource(val) {
    draftMapFilters.powerSource = val || 'ALL';
}

function setDraftFilterOnlyWithDocs(checked) {
    draftMapFilters.onlyWithDocs = !!checked;
}

function applyLayerFilters() {
    appliedMapFilters = JSON.parse(JSON.stringify(draftMapFilters));
    applyMapLayerVisibility();
    renderLayerController();
    if (typeof showToast === 'function') {
        const activeCount = getActiveFilterCount(appliedMapFilters);
        showToast(activeCount > 0 ? `🔍 ${activeCount} filter peta diterapkan.` : '🔍 Filter peta diperbarui.');
    }
}

function resetLayerFilters() {
    appliedMapFilters = getDefaultFilterState();
    draftMapFilters = getDefaultFilterState();
    applyMapLayerVisibility();
    renderLayerController();
    if (typeof showToast === 'function') {
        showToast('🔄 Semua filter peta direset.');
    }
}

// --- RENDER UI LAYER CONTROLLER ---
function renderLayerCountsOnly() {
    OVERLAY_CATEGORIES.forEach(cat => {
        cat.items.forEach(item => {
            const countEl = document.getElementById(`lc-count-${item.id}`);
            if (countEl) countEl.textContent = getLayerItemCount(item.id);
        });
    });
    const activeLayers = getActiveOverlayLayersList();
    const selLabelEl = document.getElementById('lc-selected-count-label');
    if (selLabelEl) selLabelEl.textContent = `${activeLayers.length} Layer dipilih`;
    const badgeEl = document.getElementById('lc-open-btn-badge');
    if (badgeEl) badgeEl.textContent = activeLayers.length;
}

function renderLayerActiveTabContent() {
    const container = document.getElementById('lc-tab-body');
    if (!container || layerControllerState.activeTab !== 'active') return;

    const query = (layerControllerState.searchQuery || '').toLowerCase().trim();
    const activeLayers = getActiveOverlayLayersList();
    const esc = (s) => (typeof escapeHtml === 'function') ? escapeHtml(s) : String(s || '');

    // Selected Layers Dropdown
    const selectedItemsHtml = activeLayers.length === 0
        ? `<div class="text-[11px] text-slate-400 px-2 py-2 italic">Belum ada layer overlay yang aktif.</div>`
        : activeLayers.map(item => `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0f172a]/80 border border-slate-700/60 hover:border-blue-500/40 transition">
                <div class="flex items-center gap-2 min-w-0">
                    <i class="fa-solid ${item.icon} text-xs flex-shrink-0" style="color:${item.iconColor}"></i>
                    <div class="min-w-0">
                        <div class="text-[11px] font-medium text-slate-100 truncate">${esc(item.label)}</div>
                        <div class="text-[9px] text-slate-400 truncate">${esc(item.categoryLabel)}</div>
                    </div>
                </div>
                <button type="button" onclick="toggleLayerItem('${item.id}', false)" title="Nonaktifkan layer ini" class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 hover:bg-red-900/70 text-slate-300 hover:text-red-200 border border-slate-700 flex-shrink-0 transition">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        `).join('');

    const selectedAccordionHtml = `
        <div class="rounded-xl border border-slate-700/70 bg-[#131c2e] overflow-hidden">
            <button type="button" onclick="toggleSelectedLayersDropdown()" class="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-slate-200 hover:bg-slate-800/60 transition">
                <span class="flex items-center gap-2">
                    <span class="w-2 h-2 rounded-full bg-blue-500"></span>
                    <span id="lc-selected-count-label">${activeLayers.length} Layer dipilih</span>
                </span>
                <i class="fa-solid fa-chevron-down text-[11px] text-slate-400 transition-transform" style="transform: rotate(${layerControllerState.selectedExpanded ? '180deg' : '0deg'})"></i>
            </button>
            ${layerControllerState.selectedExpanded ? `
                <div class="px-2 pb-2 pt-1 space-y-1 border-t border-slate-700/60 max-h-40 overflow-y-auto">
                    ${selectedItemsHtml}
                </div>
            ` : ''}
        </div>
    `;

    // Kategori Accordion Overlay (Infrastruktur FO & Informasi Pendukung)
    let matchedAnyCategory = false;
    const categoryBlocksHtml = OVERLAY_CATEGORIES.map(cat => {
        const catMatches = query && cat.label.toLowerCase().includes(query);
        const filteredItems = catMatches
            ? cat.items
            : cat.items.filter(item => !query || item.label.toLowerCase().includes(query));

        if (query && filteredItems.length === 0) return '';
        matchedAnyCategory = true;

        const isCollapsed = query ? false : !!layerControllerState.collapsedCategories[cat.id];
        const rowsHtml = filteredItems.map(item => {
            const isChecked = !!layerControllerState.layers[item.id];
            const itemCount = getLayerItemCount(item.id);
            return `
                <label class="lc-layer-row flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg cursor-pointer transition select-none ${isChecked ? 'bg-blue-950/35 hover:bg-blue-950/55 text-white' : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'}">
                    <div class="flex items-center gap-2.5 min-w-0">
                        <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="toggleLayerItem('${item.id}', this.checked)" class="lc-checkbox flex-shrink-0">
                        <i class="fa-solid ${item.icon} text-xs w-3.5 text-center flex-shrink-0" style="color:${isChecked ? item.iconColor : '#64748b'}"></i>
                        <span class="text-xs font-medium leading-snug break-words">${esc(item.label)}</span>
                    </div>
                    <span id="lc-count-${item.id}" class="text-[10px] font-mono px-1.5 py-0.5 rounded flex-shrink-0 ${isChecked ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30' : 'bg-slate-800 text-slate-500 border border-slate-700/70'}">${itemCount}</span>
                </label>
            `;
        }).join('');

        return `
            <div class="space-y-1.5">
                <button type="button" onclick="toggleLayerCategory('${cat.id}')" class="w-full flex items-center justify-between px-1 py-1 text-left text-xs font-bold text-slate-200 hover:text-white transition">
                    <span class="flex items-center gap-2">
                        <i class="fa-solid fa-chevron-down text-[10px] text-slate-400 transition-transform" style="transform: rotate(${isCollapsed ? '-90deg' : '0deg'})"></i>
                        <i class="fa-solid ${cat.icon} text-blue-400 text-xs"></i>
                        <span>${esc(cat.label)}</span>
                    </span>
                    <span class="text-[10px] text-slate-400 font-normal">${filteredItems.filter(i => layerControllerState.layers[i.id]).length}/${filteredItems.length}</span>
                </button>
                ${isCollapsed ? '' : `
                    <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-1.5 space-y-0.5">
                        ${rowsHtml}
                    </div>
                `}
            </div>
        `;
    }).join('');

    // Kategori 3: Layer Peta (Base Maps Real)
    const basemapMatchesCat = query && 'layer peta google maps satelit street osm esri'.includes(query);
    const filteredBasemaps = basemapMatchesCat
        ? BASEMAP_DEFINITIONS
        : BASEMAP_DEFINITIONS.filter(bm => !query || bm.label.toLowerCase().includes(query) || bm.shortLabel.toLowerCase().includes(query));

    let basemapBlockHtml = '';
    if (!query || filteredBasemaps.length > 0) {
        matchedAnyCategory = true;
        const isBmCollapsed = query ? false : !!layerControllerState.collapsedCategories.basemap;
        const bmRows = filteredBasemaps.map(bm => {
            const isSelected = layerControllerState.baseMap === bm.id;
            return `
                <label class="lc-layer-row flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg cursor-pointer transition select-none ${isSelected ? 'bg-blue-950/40 text-white' : 'text-slate-300 hover:bg-slate-800/60'}">
                    <div class="flex items-center gap-2.5 min-w-0">
                        <input type="radio" name="lc-basemap-radio" ${isSelected ? 'checked' : ''} onchange="selectBaseMapLayer('${bm.id}')" class="accent-blue-600 w-4 h-4 flex-shrink-0 cursor-pointer">
                        <i class="fa-solid ${bm.icon} text-xs w-3.5 text-center flex-shrink-0 ${isSelected ? 'text-sky-400' : 'text-slate-500'}"></i>
                        <span class="text-xs font-medium leading-snug">${esc(bm.label)}</span>
                    </div>
                    ${isSelected ? '<span class="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-blue-600 text-white flex-shrink-0">Aktif</span>' : ''}
                </label>
            `;
        }).join('');

        basemapBlockHtml = `
            <div class="space-y-1.5">
                <button type="button" onclick="toggleLayerCategory('basemap')" class="w-full flex items-center justify-between px-1 py-1 text-left text-xs font-bold text-slate-200 hover:text-white transition">
                    <span class="flex items-center gap-2">
                        <i class="fa-solid fa-chevron-down text-[10px] text-slate-400 transition-transform" style="transform: rotate(${isBmCollapsed ? '-90deg' : '0deg'})"></i>
                        <i class="fa-solid fa-map text-emerald-400 text-xs"></i>
                        <span>Layer Peta</span>
                    </span>
                    <span class="text-[10px] text-slate-400 font-normal">Base Map</span>
                </button>
                ${isBmCollapsed ? '' : `
                    <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-1.5 space-y-0.5">
                        ${bmRows}
                    </div>
                `}
            </div>
        `;
    }

    const noMatchHtml = (!matchedAnyCategory && query) ? `
        <div class="bg-[#131c2e]/80 border border-dashed border-slate-700 rounded-xl p-4 text-center space-y-1.5">
            <i class="fa-solid fa-magnifying-glass text-slate-500 text-base"></i>
            <div class="text-xs text-slate-300 font-medium">Layer tidak ditemukan untuk "${esc(layerControllerState.searchQuery)}"</div>
            <button type="button" onclick="clearLayerSearch()" class="text-[11px] text-blue-400 hover:text-blue-300 font-semibold">Reset pencarian</button>
        </div>
    ` : '';

    container.innerHTML = `
        <div class="space-y-3">
            ${selectedAccordionHtml}
            ${noMatchHtml}
            ${categoryBlocksHtml}
            ${basemapBlockHtml}
        </div>
    `;
}

function renderFiltersTabContent() {
    const container = document.getElementById('lc-tab-body');
    if (!container || layerControllerState.activeTab !== 'filters') return;

    const esc = (s) => (typeof escapeHtml === 'function') ? escapeHtml(s) : String(s || '');
    const nodeList = Array.isArray(window.nodes) ? window.nodes : [];
    const cableList = Array.isArray(window.cables) ? window.cables : [];
    const styleMap = window.nodeStyleMap || {};

    const nodeTypes = Array.from(new Set(['Gedung', 'OLT', 'POP', 'Closure', 'Handhole', 'ODC', 'ODP', 'Tiang', ...nodeList.map(n => n.type || 'Gedung')]));
    const coreSpecs = Array.from(new Set(['12 Core', '24 Core', '48 Core', '96 Core', 'Dropcore', ...cableList.map(c => c.coreSpec || '24 Core')]));

    const visibleNodes = nodeList.filter(n => doesNodePassFilters(n)).length;
    const visibleCables = cableList.filter(c => doesCablePassFilters(c)).length;
    const activeFilterCount = getActiveFilterCount(appliedMapFilters);

    const nodeTypeChips = nodeTypes.map(t => {
        const count = nodeList.filter(n => (n.type || 'Gedung') === t).length;
        const checked = draftMapFilters.nodeTypes.includes(t);
        const st = styleMap[t] || { bg: '#64748b' };
        if (count === 0 && !checked) return '';
        return `
            <button type="button" onclick="toggleDraftFilterNodeType('${esc(t)}')" class="px-2 py-1 rounded-lg text-[11px] font-semibold border flex items-center gap-1.5 transition ${checked ? 'bg-blue-600 text-white border-blue-400 shadow' : 'bg-[#0f172a] text-slate-300 border-slate-700 hover:border-slate-500'}">
                <span class="w-2 h-2 rounded-full flex-shrink-0" style="background:${st.bg}"></span>
                <span>${esc(t)}</span>
                <span class="text-[10px] opacity-80">(${count})</span>
            </button>
        `;
    }).join('');

    const coreChips = coreSpecs.map(spec => {
        const count = cableList.filter(c => (c.coreSpec || '24 Core') === spec).length;
        const checked = draftMapFilters.coreSpecs.includes(spec);
        if (count === 0 && !checked) return '';
        return `
            <button type="button" onclick="toggleDraftFilterCoreSpec('${esc(spec)}')" class="px-2 py-1 rounded-lg text-[11px] font-semibold border flex items-center gap-1 transition ${checked ? 'bg-emerald-600 text-white border-emerald-400 shadow' : 'bg-[#0f172a] text-slate-300 border-slate-700 hover:border-slate-500'}">
                <span>${esc(spec)}</span>
                <span class="text-[10px] opacity-80">(${count})</span>
            </button>
        `;
    }).join('');

    container.innerHTML = `
        <div class="space-y-3 text-xs">
            <div id="lc-filter-visibility-status" class="px-2.5 py-2 rounded-xl bg-[#131c2e] border ${activeFilterCount > 0 ? 'border-blue-500/50 text-blue-200' : 'border-slate-700/70 text-slate-300'} text-[11px]">
                Menampilkan <b>${visibleNodes}/${nodeList.length}</b> titik &amp; <b>${visibleCables}/${cableList.length}</b> jalur FO pada peta
            </div>

            <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-2.5 space-y-1.5">
                <label class="text-[11px] font-bold text-slate-300 block">Kata Kunci Gedung / Jalur FO</label>
                <input type="text" value="${esc(draftMapFilters.keyword)}" oninput="updateDraftFilterKeyword(this.value)" placeholder="Contoh: Sudirman, Thamrin, 48 Core..." class="w-full bg-[#0b111d] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500">
            </div>

            <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-2.5 space-y-2">
                <div class="flex items-center justify-between">
                    <span class="text-[11px] font-bold text-slate-300">Kategori Titik / Gedung</span>
                    <span class="text-[10px] text-slate-400">${draftMapFilters.nodeTypes.length === 0 ? 'Semua aktif' : `${draftMapFilters.nodeTypes.length} dipilih`}</span>
                </div>
                <div class="flex flex-wrap gap-1.5">
                    ${nodeTypeChips || '<span class="text-[11px] text-slate-500">Belum ada titik.</span>'}
                </div>
            </div>

            <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-2.5 space-y-2">
                <div class="flex items-center justify-between">
                    <span class="text-[11px] font-bold text-slate-300">Kapasitas Core Jalur FO</span>
                    <span class="text-[10px] text-slate-400">${draftMapFilters.coreSpecs.length === 0 ? 'Semua core' : `${draftMapFilters.coreSpecs.length} dipilih`}</span>
                </div>
                <div class="flex flex-wrap gap-1.5">
                    ${coreChips || '<span class="text-[11px] text-slate-500">Belum ada jalur kabel.</span>'}
                </div>
            </div>

            <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-2.5 space-y-2">
                <div>
                    <label class="text-[11px] font-bold text-slate-300 block mb-1">Status Koneksi Gedung</label>
                    <select onchange="setDraftFilterConnectionStatus(this.value)" class="w-full bg-[#0b111d] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500">
                        <option value="ALL" ${draftMapFilters.connectionStatus === 'ALL' ? 'selected' : ''}>Semua Jalur (${cableList.length})</option>
                        <option value="CONNECTED" ${draftMapFilters.connectionStatus === 'CONNECTED' ? 'selected' : ''}>Terhubung ke Gedung (${cableList.filter(c => c.fromBuilding || c.toBuilding).length})</option>
                        <option value="UNCONNECTED" ${draftMapFilters.connectionStatus === 'UNCONNECTED' ? 'selected' : ''}>Belum Terhubung Gedung (${cableList.filter(c => !c.fromBuilding && !c.toBuilding).length})</option>
                    </select>
                </div>

                <div>
                    <label class="text-[11px] font-bold text-slate-300 block mb-1">Sumber Power</label>
                    <select onchange="setDraftFilterPowerSource(this.value)" class="w-full bg-[#0b111d] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500">
                        <option value="ALL" ${draftMapFilters.powerSource === 'ALL' ? 'selected' : ''}>Semua Sumber Power</option>
                        <option value="Power dari Gedung Asal" ${draftMapFilters.powerSource === 'Power dari Gedung Asal' ? 'selected' : ''}>Power dari Gedung Asal</option>
                        <option value="Tanpa Power Aktif (Pasif)" ${draftMapFilters.powerSource === 'Tanpa Power Aktif (Pasif)' ? 'selected' : ''}>Tanpa Power Aktif (Pasif)</option>
                        <option value="EMPTY" ${draftMapFilters.powerSource === 'EMPTY' ? 'selected' : ''}>Belum Diisi</option>
                    </select>
                </div>

                <label class="flex items-center gap-2 pt-1 cursor-pointer select-none">
                    <input type="checkbox" ${draftMapFilters.onlyWithDocs ? 'checked' : ''} onchange="setDraftFilterOnlyWithDocs(this.checked)" class="lc-checkbox">
                    <span class="text-[11px] text-slate-200">Hanya objek dengan Foto / Data Splicing</span>
                </label>
            </div>

            <div class="grid grid-cols-2 gap-2 pt-1">
                <button type="button" onclick="resetLayerFilters()" class="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-semibold text-xs flex items-center justify-center gap-1.5 transition">
                    <i class="fa-solid fa-rotate-left"></i> Reset Filter
                </button>
                <button type="button" onclick="applyLayerFilters()" class="py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow flex items-center justify-center gap-1.5 transition">
                    <i class="fa-solid fa-check"></i> Terapkan Filter
                </button>
            </div>
        </div>
    `;
}

function renderLegendTabContent() {
    const container = document.getElementById('lc-tab-body');
    if (!container || layerControllerState.activeTab !== 'legend') return;

    const esc = (s) => (typeof escapeHtml === 'function') ? escapeHtml(s) : String(s || '');
    const styleMap = window.nodeStyleMap || {};
    const nodeList = Array.isArray(window.nodes) ? window.nodes : [];
    const cableList = Array.isArray(window.cables) ? window.cables : [];

    // 1. Marker Aktual Aplikasi (nodeStyleMap)
    const nodeLegendRows = Object.keys(styleMap).map(type => {
        const st = styleMap[type];
        const count = nodeList.filter(n => (n.type || 'Gedung') === type).length;
        return `
            <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[#0f172a]/70 border border-slate-800/80">
                <div class="flex items-center gap-2.5 min-w-0">
                    <div class="custom-marker ${st.shapeClass || ''} flex-shrink-0" style="width:24px;height:24px;background:${st.bg};font-size:10px;">
                        <i class="fa-solid ${st.icon}"></i>
                    </div>
                    <div class="min-w-0">
                        <div class="text-xs font-semibold text-slate-100 truncate">${esc(type)}</div>
                        <div class="text-[10px] text-slate-400 truncate">${esc(st.label || type)}</div>
                    </div>
                </div>
                <span class="text-[10px] font-mono text-slate-300 bg-slate-800 px-1.5 py-0.5 rounded">${count}</span>
            </div>
        `;
    }).join('');

    // 2. Warna Garis Jalur FO Aktual dari Data + Standar Sistem
    const colorCounts = {};
    cableList.forEach(c => {
        const clr = (c.color || '#2563eb').toUpperCase();
        colorCounts[clr] = (colorCounts[clr] || 0) + 1;
    });

    const colorDescriptionMap = {
        '#2563EB': 'Jalur FO Utama / 24 Core Standar',
        '#009D57': 'Jalur Akses / Distribusi Hijau (KMZ)',
        '#3F5BA9': 'Jalur Akses / Backbone Biru Tua (KMZ)',
        '#DB4436': 'Jalur Backbone Merah (KMZ / Prioritas)',
        '#F59E0B': 'Jalur Rute Khusus / Amber (KMZ)',
        '#0284C7': 'Kabel 12 Core',
        '#10B981': 'Kabel 48 Core',
        '#A855F7': 'Kabel 96 Core Backbone',
        '#F97316': 'Kabel Dropcore / Pelanggan'
    };

    const actualColors = Object.keys(colorCounts);
    const cableLegendColors = actualColors.length > 0 ? actualColors : ['#2563EB', '#10B981', '#A855F7', '#F97316'];

    const cableColorRows = cableLegendColors.map(hex => {
        const count = colorCounts[hex] || 0;
        const desc = colorDescriptionMap[hex] || `Jalur Fiber Optic (${hex})`;
        return `
            <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[#0f172a]/70 border border-slate-800/80">
                <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-7 h-2 rounded-full flex-shrink-0 shadow-sm" style="background:${hex}"></span>
                    <span class="text-xs text-slate-200 truncate">${esc(desc)}</span>
                </div>
                <span class="text-[10px] font-mono text-slate-300 bg-slate-800 px-1.5 py-0.5 rounded">${count}</span>
            </div>
        `;
    }).join('');

    container.innerHTML = `
        <div class="space-y-3 text-xs">
            <div class="space-y-1.5">
                <div class="text-[11px] font-bold text-slate-300 uppercase tracking-wider px-1">Simbol Titik &amp; Perangkat</div>
                <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-1.5 space-y-1">
                    ${nodeLegendRows}
                </div>
            </div>

            <div class="space-y-1.5">
                <div class="text-[11px] font-bold text-slate-300 uppercase tracking-wider px-1">Garis &amp; Warna Jalur FO</div>
                <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-1.5 space-y-1">
                    ${cableColorRows}
                    <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[#0f172a]/70 border border-slate-800/80">
                        <div class="flex items-center gap-2.5">
                            <span class="w-7 h-1.5 rounded-full flex-shrink-0 border-t-2 border-dashed border-cyan-300"></span>
                            <span class="text-xs text-slate-200">Animasi Aliran Cahaya Aktif</span>
                        </div>
                        <span class="text-[10px] font-semibold ${layerControllerState.layers.cableFlow ? 'text-cyan-400' : 'text-slate-500'}">${layerControllerState.layers.cableFlow ? 'ON' : 'OFF'}</span>
                    </div>
                </div>
            </div>

            <div class="space-y-1.5">
                <div class="text-[11px] font-bold text-slate-300 uppercase tracking-wider px-1">Indikator Status Peta</div>
                <div class="bg-[#131c2e]/90 border border-slate-700/70 rounded-xl p-2 space-y-2 text-[11px] text-slate-300">
                    <div class="flex items-center gap-2.5">
                        <span class="w-5 h-5 rounded-full border-2 border-dashed border-amber-400 bg-amber-400/20 flex-shrink-0"></span>
                        <span>Objek / Jalur Sedang Dipilih</span>
                    </div>
                    <div class="flex items-center gap-2.5">
                        <span class="w-5 h-5 rounded-full bg-red-600 border-2 border-white flex items-center justify-center text-[9px] text-white flex-shrink-0"><i class="fa-solid fa-triangle-exclamation"></i></span>
                        <span>Indikasi Titik Putus OTDR</span>
                    </div>
                    <div class="flex items-center gap-2.5">
                        <span class="w-5 h-5 rounded-full border-2 border-dashed border-emerald-400 bg-emerald-500/20 flex-shrink-0"></span>
                        <span>Radius Magnetic Snap Gedung (45m)</span>
                    </div>
                    <div class="flex items-center gap-2.5">
                        <span class="w-5 h-5 rounded-full bg-blue-500 border-2 border-white flex-shrink-0"></span>
                        <span>Lokasi GPS Saya</span>
                    </div>
                </div>
            </div>
        </div>
    `;
}

function renderLayerController() {
    const activeTab = layerControllerState.activeTab || 'active';
    const tabs = ['active', 'filters', 'legend'];
    const filterCount = getActiveFilterCount(appliedMapFilters);

    tabs.forEach(t => {
        const btn = document.getElementById(`lc-tab-btn-${t}`);
        if (!btn) return;
        const isCurrent = t === activeTab;
        if (isCurrent) {
            btn.className = 'py-1.5 px-2 rounded-lg text-[11px] font-bold bg-blue-600 text-white shadow transition flex items-center justify-center gap-1';
        } else {
            btn.className = 'py-1.5 px-2 rounded-lg text-[11px] font-semibold bg-[#131c2e] hover:bg-slate-800 text-slate-300 border border-slate-700/70 transition flex items-center justify-center gap-1';
        }
    });

    const filterBadge = document.getElementById('lc-filter-tab-badge');
    if (filterBadge) {
        if (filterCount > 0) {
            filterBadge.textContent = filterCount;
            filterBadge.classList.remove('hidden');
        } else {
            filterBadge.classList.add('hidden');
        }
    }

    const searchWrap = document.getElementById('lc-search-wrap');
    if (searchWrap) {
        if (activeTab === 'active') searchWrap.classList.remove('hidden');
        else searchWrap.classList.add('hidden');
    }

    const searchInput = document.getElementById('lc-search-input');
    if (searchInput && searchInput.value !== layerControllerState.searchQuery) {
        searchInput.value = layerControllerState.searchQuery;
    }

    if (activeTab === 'active') renderLayerActiveTabContent();
    else if (activeTab === 'filters') renderFiltersTabContent();
    else renderLegendTabContent();

    syncLayerControllerPanelVisibility();
}

function initLayerController() {
    if (typeof window.isCableFlowActive !== 'undefined') {
        layerControllerState.layers.cableFlow = !!window.isCableFlowActive;
    }
    if (layerControllerState.baseMap && layerControllerState.baseMap !== lastActiveBaseMapId) {
        selectBaseMapLayer(layerControllerState.baseMap);
    }
    applyMapLayerVisibility();
    renderLayerController();
    syncLayerControllerPanelVisibility();
}

if (typeof window !== 'undefined') {
    window.initLayerController = initLayerController;
    window.renderLayerController = renderLayerController;
    window.renderLayerCountsOnly = renderLayerCountsOnly;
    window.toggleLayerController = toggleLayerController;
    window.openLayerController = openLayerController;
    window.closeLayerController = closeLayerController;
    window.syncLayerControllerPanelVisibility = syncLayerControllerPanelVisibility;
    window.toggleLayerCompactMode = toggleLayerCompactMode;
    window.switchLayerControllerTab = switchLayerControllerTab;
    window.toggleLayerCategory = toggleLayerCategory;
    window.toggleSelectedLayersDropdown = toggleSelectedLayersDropdown;
    window.onLayerSearchInput = onLayerSearchInput;
    window.clearLayerSearch = clearLayerSearch;
    window.toggleLayerItem = toggleLayerItem;
    window.selectBaseMapLayer = selectBaseMapLayer;
    window.applyMapLayerVisibility = applyMapLayerVisibility;
    window.reconcileNodeMarkerVisibility = reconcileNodeMarkerVisibility;
    window.reconcileCableVisibility = reconcileCableVisibility;
    window.reconcileViewportStreams = reconcileViewportStreams;
    window.setSelectedMapObject = setSelectedMapObject;
    window.clearSelectedMapObject = clearSelectedMapObject;
    window.ensureObjectVisibleOnFocus = ensureObjectVisibleOnFocus;
    window.updateDraftFilterKeyword = updateDraftFilterKeyword;
    window.toggleDraftFilterNodeType = toggleDraftFilterNodeType;
    window.toggleDraftFilterCoreSpec = toggleDraftFilterCoreSpec;
    window.setDraftFilterConnectionStatus = setDraftFilterConnectionStatus;
    window.setDraftFilterPowerSource = setDraftFilterPowerSource;
    window.setDraftFilterOnlyWithDocs = setDraftFilterOnlyWithDocs;
    window.applyLayerFilters = applyLayerFilters;
    window.resetLayerFilters = resetLayerFilters;
    window.syncLayerControllerCableFlow = function(flowState) {
        layerControllerState.layers.cableFlow = !!flowState;
        persistLayerState();
        applyMapLayerVisibility();
        renderLayerController();
    };
}

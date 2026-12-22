const canvas        = document.getElementById('gameCanvas');
const ctx           = canvas.getContext('2d');
const initialSeed   = getUTCYYMMDD();
const langToggle    = document.getElementById('langToggle');
const themeIcon     = document.getElementById('themeIcon');
const themeToggle   = document.getElementById('themeToggle');

let actionHistory       = [];
let activeTool          = 'large';
let boardSize           = 640;
let canvasDpr           = 1;
let cellSize            = 30;
let currentHoverCell    = null;
let currentLang         = localStorage.getItem('lang') || 'EN';
let currentSeed         = initialSeed;
let dragStartCell       = null;
let isDragging          = false;
let isPinching          = false;
let nextCableId         = 1;
let padding             = 0;
let pendingTowerTouch   = false;
let pinchLastDist       = 0;
let pinchLastMid        = null;
let rng                 = new RandomSeed(initialSeed);
let strokeCableIds      = [];
let strokeMutated       = false;
let strokePath          = [];
let strokeSnapshotSaved = false;
let timerFrozen         = false;
let timerInterval       = null;
let timerRunning        = false;
let timerSeconds        = 0;
let viewOffsetX         = 0;
let viewOffsetY         = 0;
let viewScale           = 1;
let waitForTouchesEnd   = false;

const MIN_ZOOM = 1;
const MAX_ZOOM = 3.5;

let mapData = {
    startingTower   : {x: 0, y: 0},
    riverTiles      : new Set(),
    mountainTiles   : new Set(),
    capacityTiles   : [], 
    capacityMap     : new Map() 
};

let playerState = {
    extraTowers : new Set(), 
    cables      : [], 
};

function setLanguage(lang) {
    currentLang = lang;
    localStorage.setItem('lang', lang);
    if (langToggle) langToggle.innerText = lang;

    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (TRANSLATIONS[currentLang][key]) el.innerHTML = TRANSLATIONS[currentLang][key];
    });

    updateMetrics();
}

if (langToggle) langToggle.addEventListener('click', () => {
    if      (currentLang === 'EN')  setLanguage('JP');
    else if (currentLang === 'JP')  setLanguage('ID');
    else                            setLanguage('EN');
});

function saveState() {
    actionHistory.push({
        extraTowers : new Set(playerState.extraTowers),
        cables      : playerState.cables.map(c => ({...c})),
        nextCableId : nextCableId
    });

    if (actionHistory.length > 50) actionHistory.shift();
}

function undo() {
    if (actionHistory.length === 0) return;
    let prevState = actionHistory.pop();

    playerState.extraTowers = prevState.extraTowers;
    playerState.cables      = prevState.cables;
    nextCableId             = prevState.nextCableId;

    startTimer      ();
    render          ();
    updateMetrics   ();
}

function updateThemeIcon() {
    if (document.documentElement.classList.contains('dark'))    themeIcon.className = 'fa-solid fa-moon text-sm text-white';
    else                                                        themeIcon.className = 'fa-solid fa-sun text-sm text-slate-900';
}

themeToggle.addEventListener('click', () => {
    if (document.documentElement.classList.contains('dark')) {
        document.documentElement.classList  .remove     ('dark');
        localStorage                        .setItem    ('theme', 'light');
    } else {
        document.documentElement.classList  .add        ('dark');
        localStorage                        .setItem    ('theme', 'dark');
    }

    updateThemeIcon ();
    render          ();
});

if (localStorage.getItem('theme') === 'light')  document.documentElement.classList.remove   ('dark');
else                                            document.documentElement.classList.add      ('dark');

updateThemeIcon();

function startTimer() {
    if (timerFrozen) return;

    if (!timerRunning) {
        timerRunning    = true;
        let startTime   = Date.now() - (timerSeconds * 1000);

        timerInterval = setInterval(() => {
            timerSeconds = (Date.now() - startTime) / 1000;
            updateTimerUI();
        }, 33);
    }
}

function resetTimer() {
    clearInterval(timerInterval);

    timerRunning = false;
    timerSeconds = 0;
    timerFrozen  = false;

    updateTimerUI();
}

function updateTimerUI() {document.getElementById('timerDisplay').innerText = formatTimeDisplay(timerSeconds)}

function addTower(x, y) {
    let key = `${x},${y}`;
    if (!isValidTowerTile(x, y)) return;

    saveState();
    playerState.extraTowers.add(key);

    startTimer      ();
    render          ();
    updateMetrics   ();
}

function eraseAt(x, y) {
    let key             = `${x},${y}`;
    let hadTower        = playerState.extraTowers.delete(key);
    let prevCount       = playerState.cables.length;
    playerState.cables  = playerState.cables.filter(c => !(c.x1 === x && c.y1 === y) && !(c.x2 === x && c.y2 === y));
    let removedCable    = playerState.cables.length !== prevCount;

    if (hadTower || removedCable) {
        render          ();
        updateMetrics   ();

        return true;
    }

    return false;
}

function tryAddCable(x1, y1, x2, y2, type) {
    let getLineCells = (xStart, yStart, xEnd, yEnd) => {
        let cells = [];

        let dx = Math.abs(xEnd - xStart);
        let dy = Math.abs(yEnd - yStart);

        let sx = (xStart < xEnd) ? 1 : -1;
        let sy = (yStart < yEnd) ? 1 : -1;

        let err = dx - dy;
        let x   = xStart, y = yStart;

        while (true) {
            cells.push({x, y});

            if (x === xEnd && y === yEnd) break;
            let e2 = 2 * err;

            if (e2 > -dy)   {err -= dy; x += sx}
            if (e2 < dx)    {err += dx; y += sy}
        }

        return cells;
    };

    let pathCells = getLineCells(x1, y1, x2, y2);
    for (let cell of pathCells) {
        if (mapData.mountainTiles.has(`${cell.x},${cell.y}`))                           return false;
        if (type === 'towerCable' && mapData.capacityMap.has(`${cell.x},${cell.y}`))    return false;
    }

    if (type === 'towerCable') {
        let dist = Math.abs(x1 - x2) + Math.abs(y1 - y2);
        if (dist !== 1) return false;

        let activeTowers = getActiveTowers();

        let r1 = activeTowers.has(`${x1},${y1}`) ? 0 : getTowerCableReachToActiveTower(x1, y1);
        let r2 = activeTowers.has(`${x2},${y2}`) ? 0 : getTowerCableReachToActiveTower(x2, y2);

        let minReach = Math.min(r1, r2);
        if (minReach >= CABLE_LIMIT) return false;
    } else {
        let dist = Math.abs(x1 - x2) + Math.abs(y1 - y2);

        if (dist !== 1)                                         return false;
        if (isTowerLocation(x1, y1) && isTowerLocation(x2, y2)) return false;

        let k1 = `${x1},${y1}`;

        if (mapData.capacityMap.has(k1) && !isTowerLocation(x1, y1)) {
            let reach1 = getCellNetworkReachToTower(x1, y1);
            if (reach1 !== Infinity) return false;
        }

        let activeTowers = getActiveTowers();

        let r1 = isTowerLocation(x1, y1) ? (activeTowers.has(`${x1},${y1}`) ? 0 : Infinity) : getCellNetworkReachToTower(x1, y1);
        let r2 = isTowerLocation(x2, y2) ? (activeTowers.has(`${x2},${y2}`) ? 0 : Infinity) : getCellNetworkReachToTower(x2, y2);

        let minReach = Math.min(r1, r2);
        if (minReach >= CABLE_LIMIT) return false;
    }

    playerState.cables.push({id: nextCableId++, x1, y1, x2, y2, type});

    startTimer      ();
    render          ();
    updateMetrics   ();

    return true;
}

function updateMetrics() {
    let totalCost = 0;
    let totalDays = 0;

    totalCost += playerState.extraTowers.size * 1000;
    totalDays += playerState.extraTowers.size * 60;

    playerState.cables.forEach(c => {
        if      (c.type === 'small')        {totalCost += 2;    totalDays += 1}
        else if (c.type === 'large')        {totalCost += 3;    totalDays += 2}
        else if (c.type === 'towerCable')   {totalCost += 40;   totalDays += 30}
    });

    let riverCrossings = 0;

    playerState.cables.forEach(c => {
        let dx = Math.abs(c.x2 - c.x1);
        let dy = Math.abs(c.y2 - c.y1);

        let sx = (c.x1 < c.x2) ? 1 : -1;
        let sy = (c.y1 < c.y2) ? 1 : -1;

        let err = dx - dy;
        let x   = c.x1, y = c.y1;

        while (true) {
            let e2 = 2 * err;

            if (e2 > -dy)   {err -= dy; x += sx}
            if (e2 < dx)    {err += dx; y += sy}

            let k = `${x},${y}`;

            if (mapData.riverTiles.has(k))  riverCrossings++;
            if (x === c.x2 && y === c.y2)   break;
        }
    });

    totalCost += riverCrossings * 40;
    totalDays += riverCrossings * 30;

    let servedCapacity  = 0;
    let totalCapacity   = mapData.capacityTiles.reduce((sum, tile) => sum + tile.capacity, 0);
    let flowMap         = computeNetworkFlow();

    mapData.capacityTiles.forEach(capTile => {
        let delivered = flowMap.get(`${capTile.x},${capTile.y}`) || 0;

        if      (delivered >= capTile.capacity) servedCapacity += capTile.capacity;
        else if (delivered > 0)                 servedCapacity += delivered;
    });

    let remainingCapacity   = Math.max(0, totalCapacity - servedCapacity);
    let finalScore          = remainingCapacity > 0 ? "N/A" : ((totalCost * totalDays) + Math.floor(timerSeconds));

    if (servedCapacity === totalCapacity && timerRunning && !timerFrozen) {
        timerFrozen = true;
        clearInterval(timerInterval);
        timerRunning = false;
    } else if (servedCapacity < totalCapacity && timerFrozen) {
        timerFrozen = false;
        startTimer();
    }

    document.getElementById('statCapacity')         .innerText = `${servedCapacity}/${totalCapacity}`;
    document.getElementById('statRiverCrossings')   .innerText = riverCrossings;
    document.getElementById('statCost')             .innerText = formatNumber(totalCost);
    document.getElementById('statTime')             .innerText = formatNumber(totalDays);
    document.getElementById('statScore')            .innerText = typeof finalScore === 'number' ? formatNumber(finalScore) : finalScore;

    const capacityCard = document.getElementById('statCapacityCard');

    if (servedCapacity === totalCapacity) {
        capacityCard.className = "p-3 rounded-xl border shadow-sm dark:shadow-none transition-colors duration-200 bg-[#329632] border-[#329632] text-white";
        capacityCard.querySelectorAll('div').forEach(el => el.classList.replace('text-slate-900', 'text-white'));
    } else {
        capacityCard.className = "p-3 rounded-xl border shadow-sm dark:shadow-none transition-colors duration-200 bg-[#fa3232] border-[#fa3232] text-white";
        capacityCard.querySelectorAll('div').forEach(el => el.classList.replace('text-slate-900', 'text-white'));
    }

    return {drawTime: timerSeconds, cost: totalCost, buildTime: totalDays, servedCapacity, remainingCapacity, score: finalScore};
}

let isTouchDevice = false;

window.addEventListener('touchstart', function onFirstTouch() {
    isTouchDevice = true;
    window.removeEventListener('touchstart', onFirstTouch, false);
}, {once: true});

function clampView() {
    viewScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, viewScale));

    if (viewScale <= 1.001) {
        viewScale   = 1;
        viewOffsetX = 0;
        viewOffsetY = 0;
    } else {
        const minOffset = boardSize - boardSize * viewScale;

        viewOffsetX = Math.max(minOffset, Math.min(0, viewOffsetX));
        viewOffsetY = Math.max(minOffset, Math.min(0, viewOffsetY));
    }

    const zoomResetBtn = document.getElementById('btnZoomReset');
    if (zoomResetBtn) zoomResetBtn.innerText = `${Math.round(viewScale * 100)}%`;
}

function resetView() {
    viewScale   = 1;
    viewOffsetX = 0;
    viewOffsetY = 0;

    clampView   ();
    render      ();
}

function zoomAt(targetScale, clientX, clientY) {
    const rect      = canvas.getBoundingClientRect();
    const clamped   = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetScale));

    if (!rect.width || !rect.height) {
        viewScale = clamped;

        clampView   ();
        render      ();

        return;
    }

    const localX = (clientX !== undefined) ? (clientX - rect.left)  * (boardSize / rect.width)  : boardSize / 2;
    const localY = (clientY !== undefined) ? (clientY - rect.top)   * (boardSize / rect.height) : boardSize / 2;
    const worldX = (localX - viewOffsetX) / viewScale;
    const worldY = (localY - viewOffsetY) / viewScale;

    viewScale   = clamped;
    viewOffsetX = localX - worldX * viewScale;
    viewOffsetY = localY - worldY * viewScale;

    clampView   ();
    render      ();
}

function updateMagnifier(clientX, clientY) {
    const magnifier = document.getElementById('magnifier');
    const wrapper   = document.getElementById('boardWrapper');

    if (!isTouchDevice || !isDragging || isPinching || viewScale >= 2.2 || !currentHoverCell) {
        magnifier.classList.add('hidden');
        return;
    }

    const rect      = wrapper.getBoundingClientRect();
    const x         = clientX - rect.left;
    const y         = clientY - rect.top;
    const halfSize  = 64;
    const offsetY   = (y < 130) ? 108 : -108;
    const clampedX  = Math.max(halfSize + 4, Math.min(rect.width - halfSize - 4, x));
    const clampedY  = Math.max(halfSize + 4, Math.min(rect.height - halfSize - 4, y + offsetY));

    magnifier.style.left    = `${clampedX}px`;
    magnifier.style.top     = `${clampedY}px`;

    magnifier.classList.remove('hidden');
    const mCanvas = document.getElementById('magnifierCanvas');

    if (mCanvas) {
        const mCtx = mCanvas.getContext('2d');

        mCtx.clearRect      (0, 0, mCanvas.width, mCanvas.height);
        drawMagnifiedView   (mCtx, currentHoverCell.x, currentHoverCell.y);
    }
}

function hideMagnifier() {document.getElementById('magnifier').classList.add('hidden')}

function isStepWalkable(x, y, tool) {
    if (x < 0 || x >= GRID_SIZE || y < 0 || y >= GRID_SIZE) return false;
    const key = `${x},${y}`;

    if (mapData.mountainTiles.has(key))                         return false;
    if (tool === 'towerCable' && mapData.capacityMap.has(key))  return false;

    return true;
}

function applySingleCableStep(nextCell) {
    if (!dragStartCell) return false;

    if (strokePath.length >= 2) {
        const prevCell = strokePath[strokePath.length - 2];

        if (prevCell.x === nextCell.x && prevCell.y === nextCell.y) {
            const lastCableId = strokeCableIds.pop();
            strokePath.pop();

            if (lastCableId !== undefined) {
                playerState.cables = playerState.cables.filter(c => c.id !== lastCableId);

                render          ();
                updateMetrics   ();
            }

            dragStartCell = nextCell;
            return true;
        }
    }

    const added = tryAddCable(dragStartCell.x, dragStartCell.y, nextCell.x, nextCell.y, activeTool);

    if (added) {
        strokeCableIds  .push(nextCableId - 1);
        strokePath      .push(nextCell);

        dragStartCell = nextCell;
        strokeMutated = true;

        return true;
    }

    return false;
}

function stepCableDragTo(targetCell) {
    if (!dragStartCell || !targetCell) return;

    let dist = Math.abs(targetCell.x - dragStartCell.x) + Math.abs(targetCell.y - dragStartCell.y);
    if (dist === 0 || dist > 6) return;

    let steps = 0;

    while (steps < 6 && (dragStartCell.x !== targetCell.x || dragStartCell.y !== targetCell.y)) {
        steps++;

        const dx = targetCell.x - dragStartCell.x;
        const dy = targetCell.y - dragStartCell.y;
        const sx = Math.sign(dx);
        const sy = Math.sign(dy);

        const horiz = sx !== 0 ? {x: dragStartCell.x + sx, y: dragStartCell.y} : null;
        const vert  = sy !== 0 ? {x: dragStartCell.x, y: dragStartCell.y + sy} : null;

        let chosen = null;

        if (horiz && vert) {
            const hOk = isStepWalkable(horiz.x, horiz.y,    activeTool);
            const vOk = isStepWalkable(vert.x,  vert.y,     activeTool);

            if      (hOk && !vOk) chosen = horiz;
            else if (vOk && !hOk) chosen = vert;
            else {
                const hRiver = mapData.riverTiles.has(`${horiz.x},${horiz.y}`);
                const vRiver = mapData.riverTiles.has(`${vert.x},${vert.y}`);

                if      (!hRiver && vRiver) chosen = horiz;
                else if (!vRiver && hRiver) chosen = vert;
                else                        chosen = Math.abs(dx) >= Math.abs(dy) ? horiz : vert;
            }
        } else chosen = horiz || vert;

        if (!chosen || !applySingleCableStep(chosen)) break;
    }
}

function finishStroke(revert = false) {
    if (strokeSnapshotSaved) {
        if (revert) {
            const prevState = actionHistory.pop();

            if (prevState) {
                playerState.extraTowers = prevState.extraTowers;
                playerState.cables      = prevState.cables;
                nextCableId             = prevState.nextCableId;

                updateMetrics();
            }
        } else if (!strokeMutated) actionHistory.pop();
    }

    isDragging          = false;
    dragStartCell       = null;
    pendingTowerTouch   = false;
    strokePath          = [];
    strokeCableIds      = [];
    strokeMutated       = false;
    strokeSnapshotSaved = false;

    hideMagnifier   ();
    render          ();
}

canvas.addEventListener('mousedown', (e) => {
    const gridPos = canvasToGrid(e.clientX, e.clientY);
    if (!gridPos) return;

    if (activeTool === 'tower') addTower(gridPos.x, gridPos.y);
    else if (activeTool === 'eraser') {
        saveState();

        strokeSnapshotSaved = true;
        strokeMutated       = false;
        isDragging          = true;
        dragStartCell       = gridPos;
        currentHoverCell    = gridPos;

        if (eraseAt(gridPos.x, gridPos.y)) strokeMutated = true;
    } else {
        saveState();

        strokeSnapshotSaved = true;
        strokeMutated       = false;
        isDragging          = true;
        dragStartCell       = gridPos;
        currentHoverCell    = gridPos;
        strokePath          = [gridPos];
        strokeCableIds      = [];
    }
});

canvas.addEventListener('mousemove', (e) => {
    const gridPos       = canvasToGrid(e.clientX, e.clientY);
    currentHoverCell    = gridPos;

    if (isDragging && gridPos) {
        if (activeTool === 'eraser') {
            if (eraseAt(gridPos.x, gridPos.y)) strokeMutated = true;
        } else if (activeTool !== 'tower' && dragStartCell) stepCableDragTo(gridPos);
    }

    render();
});

canvas.addEventListener('mouseleave', () => {
    currentHoverCell = null;
    finishStroke(false);
});

window.addEventListener('mouseup', () => {if (isDragging) finishStroke(false)});

function getTouchDistance(t1, t2) {
    const dx = t1.clientX - t2.clientX;
    const dy = t1.clientY - t2.clientY;

    return Math.hypot(dx, dy);
}

function getTouchMidpoint(t1, t2) {return {x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2}}

canvas.addEventListener('touchstart', (e) => {
    e.preventDefault();

    if (e.touches.length >= 2) {
        if (isDragging) finishStroke(true);

        isPinching          = true;
        waitForTouchesEnd   = true;
        currentHoverCell    = null;
        pinchLastDist       = getTouchDistance(e.touches[0], e.touches[1]);
        pinchLastMid        = getTouchMidpoint(e.touches[0], e.touches[1]);

        hideMagnifier   ();
        render          ();

        return;
    }

    if (waitForTouchesEnd || e.touches.length !== 1) return;

    const touch = e.touches[0];

    const gridPos = canvasToGrid(touch.clientX, touch.clientY);
    if (!gridPos) return;

    currentHoverCell = gridPos;

    if (activeTool === 'tower') {
        isDragging          = true;
        pendingTowerTouch   = true;
        dragStartCell       = gridPos;

        updateMagnifier(touch.clientX, touch.clientY);
    } else if (activeTool === 'eraser') {
        saveState();

        strokeSnapshotSaved = true;
        strokeMutated       = false;
        isDragging          = true;
        dragStartCell       = gridPos;

        if (eraseAt(gridPos.x, gridPos.y)) strokeMutated = true;
        updateMagnifier(touch.clientX, touch.clientY);
    } else {
        saveState();

        strokeSnapshotSaved = true;
        strokeMutated       = false;
        isDragging          = true;
        dragStartCell       = gridPos;
        strokePath          = [gridPos];
        strokeCableIds      = [];

        updateMagnifier(touch.clientX, touch.clientY);
    }

    render();
}, {passive: false});

canvas.addEventListener('touchmove', (e) => {
    e.preventDefault();

    if (isPinching && e.touches.length >= 2) {
        const dist  = getTouchDistance(e.touches[0], e.touches[1]);
        const mid   = getTouchMidpoint(e.touches[0], e.touches[1]);
        const rect  = canvas.getBoundingClientRect();

        if (pinchLastDist > 0 && pinchLastMid && rect.width && rect.height) {
            const scaleFactor   = dist / pinchLastDist;
            const prevLocalX    = (pinchLastMid.x   - rect.left)    * (boardSize / rect.width);
            const prevLocalY    = (pinchLastMid.y   - rect.top)     * (boardSize / rect.height);
            const currLocalX    = (mid.x            - rect.left)    * (boardSize / rect.width);
            const currLocalY    = (mid.y            - rect.top)     * (boardSize / rect.height);
            const worldX        = (prevLocalX       - viewOffsetX)  / viewScale;
            const worldY        = (prevLocalY       - viewOffsetY)  / viewScale;

            viewScale   = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, viewScale * scaleFactor));
            viewOffsetX = currLocalX - worldX * viewScale;
            viewOffsetY = currLocalY - worldY * viewScale;

            clampView   ();
            render      ();
        }

        pinchLastDist   = dist;
        pinchLastMid    = mid;

        return;
    }

    if (waitForTouchesEnd || !isDragging || e.touches.length !== 1) return;

    const touch         = e.touches[0];
    const gridPos       = canvasToGrid(touch.clientX, touch.clientY);
    currentHoverCell    = gridPos;

    if (gridPos) {
        updateMagnifier(touch.clientX, touch.clientY);

        if (activeTool === 'eraser') {
            if (eraseAt(gridPos.x, gridPos.y)) strokeMutated = true;
        } else if (activeTool !== 'tower' && dragStartCell) stepCableDragTo(gridPos);
    } else hideMagnifier();

    render();
}, {passive: false});

canvas.addEventListener('touchend', (e) => {
    if (isPinching) {
        if (e.touches.length < 2) {
            isPinching      = false;
            pinchLastDist   = 0;
            pinchLastMid    = null;
        }

        if (e.touches.length === 0) waitForTouchesEnd = false;
        return;
    }

    if (waitForTouchesEnd) {
        if (e.touches.length === 0) waitForTouchesEnd = false;
        return;
    }

    if (pendingTowerTouch && currentHoverCell) {
        const target        = currentHoverCell;
        pendingTowerTouch   = false;
        isDragging          = false;
        dragStartCell       = null;
        currentHoverCell    = null;

        hideMagnifier   ();
        addTower        (target.x, target.y);

        return;
    }

    currentHoverCell = null;
    finishStroke(false);
});

canvas.addEventListener('touchcancel', () => {
    isPinching          = false;
    waitForTouchesEnd   = false;
    currentHoverCell    = null;

    finishStroke(true);
});

const btnZoomIn     = document.getElementById('btnZoomIn');
const btnZoomOut    = document.getElementById('btnZoomOut');
const btnZoomReset  = document.getElementById('btnZoomReset');

if (btnZoomIn)      btnZoomIn       .addEventListener('click', () => zoomAt(viewScale + 0.5));
if (btnZoomOut)     btnZoomOut      .addEventListener('click', () => zoomAt(viewScale - 0.5));
if (btnZoomReset)   btnZoomReset    .addEventListener('click', resetView);

document.querySelectorAll('.tool-btn').forEach(btn => {btn.addEventListener('click', () => {
    document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('tool-btn-active'));
    btn.classList.add('tool-btn-active');
    activeTool = btn.dataset.tool;
})});

document.getElementById('btnLoadSeed').addEventListener('click', () => {
    let val = document.getElementById('seedInput').value || "051002";
    generateMap(val);
});

document.getElementById('btnRandomSeed').addEventListener('click', () => {
    let val = generateRandom6CharSeed();
    generateMap(val);
});

document.getElementById('seedInput').addEventListener('input', (e) => {e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')});

document.getElementById('btnReset').addEventListener('click', () => {
    actionHistory = [];

    playerState.extraTowers.clear();
    playerState.cables = [];

    resetTimer      ();
    render          ();
    updateMetrics   ();
});

document.getElementById('btnFinish').addEventListener('click', () => {
    let res = updateMetrics();

    clearInterval(timerInterval);
    timerRunning = false;

    document.getElementById('modalStatScore')           .innerText = typeof res.score === 'number' ? formatNumber(res.score) : res.score;
    document.getElementById('modalStatCost')            .innerText = formatNumber(res.cost);
    document.getElementById('modalStatTime')            .innerText = formatNumber(res.buildTime);
    document.getElementById('modalTimerDisplay')        .innerText = formatTimeDisplay(res.drawTime);
    document.getElementById('modalStatCapacity')        .innerText = `${res.servedCapacity}/35`;
    document.getElementById('modalStatRiverCrossings')  .innerText = document.getElementById('statRiverCrossings').innerText;

    const modalCanvas = document.getElementById('modalCanvas');
    drawBoardToCanvas(modalCanvas);

    const t         = TRANSLATIONS[currentLang];
    const shareText = `🗼 ${t.gameTitle}
${t.shareSeed}: ${currentSeed}
${t.shareScore}: ${document     .getElementById('modalStatScore')       .innerText}
${t.shareBuildCost}: ${document .getElementById('modalStatCost')        .innerText}
${t.shareBuildTime}: ${document .getElementById('modalStatTime')        .innerText}
${t.shareDrawTime}: ${document  .getElementById('modalTimerDisplay')    .innerText}
https://frittutisna.github.io/Towers/`;

    document.getElementById('shareResultText').value = shareText;
    document.getElementById('resultModal').classList.remove('hidden');
});

document.getElementById('btnDownloadMap').addEventListener('click', () => {
    const modalCanvas   = document.getElementById('modalCanvas');
    const link          = document.createElement('a');

    link.download   = `Towers-${currentSeed}.png`;
    link.href       = modalCanvas.toDataURL('image/png');

    link.click();
});

document.getElementById('btnCloseModal').addEventListener('click', () => {document.getElementById('resultModal').classList.add('hidden')});

document.getElementById('btnCopyShare').addEventListener('click', () => {
    const textarea = document.getElementById('shareResultText');
    textarea.select();

    navigator.clipboard.writeText(textarea.value).then(() => {
        const btn       = document.getElementById('btnCopyShare');
        const isDark    = document.documentElement.classList.contains('dark');
        const color     = isDark ? 'text-white' : 'text-slate-700';

        btn.innerHTML = `<i class="fa-solid fa-check text-sm ${color}"></i>`;
        setTimeout(() => {btn.innerHTML = '<i class="fa-regular fa-copy text-sm"></i>'}, 2000);
    });
});

document.getElementById('btnNewSeedModal').addEventListener('click', () => {
    document.getElementById('resultModal').classList.add('hidden');
    let val = generateRandom6CharSeed();
    generateMap(val);
});

document.getElementById('btnUndo').addEventListener('click', undo);

function initGame() {
    setLanguage             (currentLang);
    populateHTMLGridLabels  ();
    resizeCanvas            ();
    generateMap             (initialSeed);
}

window.addEventListener('resize', resizeCanvas);

if (document.readyState === 'loading') {
    document    .addEventListener('DOMContentLoaded',   initGame);
    window      .addEventListener('load',               resizeCanvas);
} else initGame();
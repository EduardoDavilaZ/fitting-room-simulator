$(function () {
    let state = loadState();
    let activeSession = null;
    let currentRoute = 'home'; // 'home' | 'keypad'

    const FALLBACK_HOME_HTML = `
        <section id="homeView" class="child-view home-view d-flex flex-column justify-content-center align-items-center">
            <div class="status-cards d-flex justify-content-center align-items-center">
                <div class="status-item text-center">
                    <div class="status-box available d-flex justify-content-center align-items-center"><span id="availableCount">25</span></div>
                    <p class="status-label">Rooms available</p>
                </div>
                <div class="status-item text-center">
                    <div class="status-box used d-flex justify-content-center align-items-center"><span id="usedCount">0</span></div>
                    <p class="status-label">Rooms used</p>
                </div>
            </div>
            <div class="instruction-container text-center">
                <p id="instructionText" class="instruction-text">Scan a token to begin</p>
                <small id="mlStatusHint" class="ml-hint d-block text-muted">Cargando modelo ML y cámara frontal...</small>
            </div>
            <div class="cam-strip">
                <div class="cam-frame">
                    <video id="camVideo" playsinline autoplay muted></video>
                    <div id="proxIndicator" class="prox-badge">Lejos</div>
                </div>
            </div>
        </section>`;

    const FALLBACK_KEYPAD_HTML = `
        <section id="keypadView" class="child-view keypad-view">
            <div class="keypad-container">
                <div class="keypad-body">
                    <div class="numpad-grid">
                        <button type="button" class="num-key" data-digit="1">1</button>
                        <button type="button" class="num-key" data-digit="2">2</button>
                        <button type="button" class="num-key" data-digit="3">3</button>
                        <button type="button" class="num-key" data-digit="4">4</button>
                        <button type="button" class="num-key" data-digit="5">5</button>
                        <button type="button" class="num-key" data-digit="6">6</button>
                        <button type="button" class="num-key" data-digit="7">7</button>
                        <button type="button" class="num-key" data-digit="8">8</button>
                        <button type="button" class="num-key" data-digit="9">9</button>
                        <button type="button" class="num-key num-key-sm" id="clearKey">C</button>
                        <button type="button" class="num-key" data-digit="0">0</button>
                        <button type="button" class="num-key num-key-sm" id="backspaceKey">←</button>
                    </div>
                    <div class="center-display">
                        <div class="top-items-row">
                            <span id="leftBoxLabel" class="box-caption">Cantidad: </span>
                            <input type="text" id="enteredInfoText" class="items-input-box" inputmode="numeric" maxlength="2" value="0" aria-label="Cantidad">
                        </div>
                        <div id="tokenYellowBox" class="token-yellow-box">1</div>
                    </div>
                    <div class="action-column d-flex flex-column justify-content-center">
                        <button type="button" id="closeBtn" class="action-btn">Cancelar</button>
                        <button type="button" id="finishBtn" class="action-btn">Finalizar</button>
                    </div>
                </div>
            </div>
        </section>`;

    function formatStatusLabel(status) {
        if (status === 'IN_ROOM') return 'Ocupado';
        if (status === 'PENDING_ENTRY') return 'Pendiente Finalizar';
        return 'Libre';
    }

    function renderHome() {
        const used = getOccupiedRoomsSet(state).size;
        const available = Math.max(0, TOTAL_ROOMS - used);
        $('#availableCount').text(available);
        $('#usedCount').text(used);
        $('#similarityRange').val(state.similarityThreshold);
        $('#similarityValue').text(state.similarityThreshold.toFixed(2));
    }

    function renderKeypad() {
        if (!activeSession) return;

        const qty = activeSession.inputBuffer === '' ? '0' : activeSession.inputBuffer;
        if (activeSession.mode === 'ENTRY') {
            $('#leftBoxLabel').text('Cantidad: ');
            $('#enteredInfoText').val(qty);
            $('#tokenYellowBox').text(activeSession.roomNumber);
        } else {
            $('#leftBoxLabel').text('Devolución: ');
            $('#enteredInfoText').val(qty);
            $('#tokenYellowBox').text(activeSession.itemsEntered);
        }
    }

    function mountView(htmlString, fallbackHtml, urlPath) {
        return new Promise((resolve) => {
            $.ajax({
                url: urlPath,
                dataType: 'html',
                cache: false
            })
                .done((data) => {
                    $('#pageOutlet').html(data);
                    resolve();
                })
                .fail(() => {
                    $('#pageOutlet').html(htmlString || fallbackHtml);
                    resolve();
                });
        });
    }

    async function navigateToHome() {
        currentRoute = 'home';
        activeSession = null;
        await mountView('', FALLBACK_HOME_HTML, 'html/home.html');
        renderHome();

        const videoEl = $('#camVideo').get(0);
        if (VisionEngine.stream && videoEl) {
            videoEl.srcObject = VisionEngine.stream;
        }
        VisionEngine.startLoop(
            () => $('#camVideo').get(0),
            () => currentRoute === 'home',
            (isNear, diff, customStatus) => {
                if (isNear) {
                    $('#proxIndicator').text(`Cerca (${Math.round(diff)})`).addClass('near');
                } else {
                    $('#proxIndicator').text('Lejos').removeClass('near');
                }
                if (customStatus) $('#mlStatusHint').text(customStatus);
            },
            onEmbeddingCaptured
        );
    }

    async function navigateToKeypad() {
        VisionEngine.stopLoop();
        currentRoute = 'keypad';
        await mountView('', FALLBACK_KEYPAD_HTML, 'html/keypad.html');
        renderKeypad();
    }

    function onEmbeddingCaptured(embedding) {
        const match = findMatchingObject(state, embedding);

        if (match) {
            const { objId, score } = match;
            const existing = state.objects[objId];
            $('#simScoreText').text(`Reconocido ${objId} (${(score * 100).toFixed(0)}%)`);

            if (existing && existing.status === 'IN_ROOM') {
                existing.altEmbedding = embedding;
                state.lastObjectId = objId;
                saveState(state);

                activeSession = {
                    objId,
                    roomNumber: existing.roomNumber,
                    itemsEntered: existing.itemsEntered,
                    mode: 'RETURN',
                    inputBuffer: ''
                };
                navigateToKeypad();
                return;
            }

            const reserved = activeSession ? activeSession.roomNumber : null;
            const roomNumber = assignRandomFreeRoom(state, reserved);
            if (!roomNumber) {
                $('#mlStatusHint').text('No hay probadores libres (25/25 ocupados).');
                return;
            }

            state.objects[objId] = {
                ...existing,
                roomNumber,
                itemsEntered: 0,
                itemsReturned: 0,
                status: 'PENDING_ENTRY',
                embedding,
                altEmbedding: existing.altEmbedding || null
            };
            state.lastObjectId = objId;
            saveState(state);

            activeSession = {
                objId,
                roomNumber,
                itemsEntered: 0,
                mode: 'ENTRY',
                inputBuffer: ''
            };
            navigateToKeypad();
            return;
        }

        const reserved = activeSession ? activeSession.roomNumber : null;
        const roomNumber = assignRandomFreeRoom(state, reserved);
        if (!roomNumber) {
            $('#mlStatusHint').text('No hay probadores libres (25/25 ocupados).');
            return;
        }

        const newId = `OBJ-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
        state.objects[newId] = {
            objId: newId,
            roomNumber,
            itemsEntered: 0,
            itemsReturned: 0,
            status: 'PENDING_ENTRY',
            embedding,
            altEmbedding: null
        };
        state.lastObjectId = newId;
        saveState(state);

        $('#simScoreText').text(`Nuevo objeto ${newId} -> Room #${roomNumber} (pendiente Finalizar)`);
        activeSession = {
            objId: newId,
            roomNumber,
            itemsEntered: 0,
            mode: 'ENTRY',
            inputBuffer: ''
        };
        navigateToKeypad();
    }

    // Delegación de eventos en #pageOutlet para vistas cargadas dinámicamente
    $('#pageOutlet').on('click', '.num-key[data-digit]', function () {
        if (!activeSession) return;
        const digit = $(this).attr('data-digit');
        if (activeSession.inputBuffer.length >= 2) return;
        activeSession.inputBuffer = activeSession.inputBuffer === '0' ? digit : activeSession.inputBuffer + digit;
        renderKeypad();
    });

    $('#pageOutlet').on('click', '#clearKey', function () {
        if (!activeSession) return;
        activeSession.inputBuffer = '';
        renderKeypad();
    });

    $('#pageOutlet').on('click', '#backspaceKey', function () {
        if (!activeSession) return;
        activeSession.inputBuffer = activeSession.inputBuffer.slice(0, -1);
        renderKeypad();
    });

    $('#pageOutlet').on('click', '#closeBtn', function () {
        if (activeSession && activeSession.mode === 'ENTRY') {
            const record = state.objects[activeSession.objId];
            if (record && record.status === 'PENDING_ENTRY') {
                record.status = 'COMPLETED';
                saveState(state);
            }
        }
        navigateToHome();
    });

    $('#pageOutlet').on('click', '#finishBtn', function () {
        if (!activeSession) return;
        const qty = parseInt(activeSession.inputBuffer || '0', 10);
        const record = state.objects[activeSession.objId];

        if (record) {
            if (activeSession.mode === 'ENTRY') {
                record.itemsEntered = Number.isNaN(qty) ? 0 : qty;
                record.status = 'IN_ROOM';
            } else {
                record.itemsReturned = Number.isNaN(qty) ? 0 : qty;
                record.status = 'COMPLETED';
            }
            state.lastObjectId = record.objId;
            saveState(state);
        }
        navigateToHome();
    });

    $('#pageOutlet').on('input', '#enteredInfoText', function () {
        if (!activeSession) return;
        const cleaned = $(this).val().replace(/\D/g, '').slice(0, 2);
        activeSession.inputBuffer = cleaned;
        $(this).val(cleaned === '' ? '0' : cleaned);
    });

    // Navbar y modal de ajustes
    $('#logoFullscreenBtn').on('click', async function () {
        const docEl = document.documentElement;
        const isFull = document.fullscreenElement || document.webkitFullscreenElement;
        try {
            if (!isFull) {
                if (docEl.requestFullscreen) await docEl.requestFullscreen();
                else if (docEl.webkitRequestFullscreen) docEl.webkitRequestFullscreen();
            } else {
                if (document.exitFullscreen) await document.exitFullscreen();
                else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
            }
        } catch {
            $('#mlStatusHint').text('Pantalla completa no permitida en este contexto.');
        }
    });

    $('#settingsBtn').on('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        $('#settingsOverlay').css('display', 'flex');
    });

    $('#closeSettingsBtn').on('click', function () {
        $('#settingsOverlay').hide();
    });

    $('#similarityRange').on('input', function () {
        const val = parseFloat($(this).val());
        state.similarityThreshold = Number.isNaN(val) ? 0.78 : val;
        $('#similarityValue').text(state.similarityThreshold.toFixed(2));
        saveState(state);
    });

    $('#restartCamBtn').on('click', async function () {
        await VisionEngine.initCamera($('#camVideo').get(0), (msg) => {
            $('#modalMlState').text(`Estado: ${msg}`);
        });
    });

    $('#resetRoomsBtn').on('click', function () {
        state = createInitialState();
        saveState(state);
        renderHome();
        $('#settingsOverlay').hide();
    });

    // Arranque inicial
    (async function boot() {
        await navigateToHome();
        await VisionEngine.initCamera($('#camVideo').get(0), (msg) => {
            $('#modalMlState').text(`Estado: ${msg}`);
        });
        await VisionEngine.loadModel((msg) => {
            $('#mlStatusHint').text(msg);
            $('#modalMlState').text(`Estado: ${msg}`);
        });
    })();
});
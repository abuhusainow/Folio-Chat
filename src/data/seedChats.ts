import type { Conversation } from '../types/chat';

/**
 * Deterministic pre-seeded German branching conversation so users immediately
 * experience multi-level sub-branches, an abandoned ("abgebrochen") branch,
 * and the interactive 2D tree graph right on first load.
 */
export function createSeedConversations(): Conversation[] {
  const baseTime = 1763500000000;

  const strategyChat: Conversation = {
    id: 'chat_seed_strategy',
    title: 'Produktstrategie: Urban-Mobility App',
    createdAt: baseTime,
    updatedAt: baseTime + 1000 * 60 * 14,
    model: 'gemini-3.1-flash-lite',
    presetId: 'flash-lite-instant',
    contextMode: 'compact',
    rootIds: ['n_root_u1'],
    activeNodeId: 'n_b1_sub1_m',
    nodes: {
      n_root_u1: {
        id: 'n_root_u1',
        parentId: null,
        role: 'user',
        content:
          'Wir planen eine neue Urban-Mobility-App für mittelgroße Städte in Deutschland. Welche drei strategischen Richtungen sollten wir für das MVP vergleichen?',
        createdAt: baseTime,
        status: 'active',
      },
      n_root_m1: {
        id: 'n_root_m1',
        parentId: 'n_root_u1',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: `Für mittelgroße deutsche Städte (100.000–400.000 Einwohner) bieten sich drei klar unterscheidbare MVP-Richtungen an:

1. **Multimodaler Pendler-Kompass (ÖPNV + Fahrrad + Sharing)**
   Kombiniert Echtzeit-Abfahrten, sichere Radrouten und Leihräder in einer Oberfläche mit Fokus auf Tür-zu-Tür-Verlässlichkeit.

2. **B2B-Mobilitätsbudget für regionale Arbeitgeber**
   Unternehmen stellen Mitarbeitenden ein monatliches Budget für ÖPNV, Carsharing und E-Bike-Leasing bereit — automatisiert abgerechnet.

3. **Nachbarschafts-Carsharing (Peer-to-Peer)**
   Private Fahrzeuge in Wohnquartieren werden über digitale Schlüsselboxen geteilt.

Von dieser Stelle aus kannst du für jede Richtung einen eigenen **Branch** öffnen und tief vergleichen.`,
        createdAt: baseTime + 1000 * 60 * 1,
        status: 'active',
      },

      // Branch 1: Pendler-Kompass
      n_b1_u: {
        id: 'n_b1_u',
        parentId: 'n_root_m1',
        role: 'user',
        isBranchStart: true,
        branchLabel: 'Pendler-Kompass',
        content:
          'Lass uns Richtung 1 (Multimodaler Pendler-Kompass) vertiefen. Welche Kernfunktionen braucht die erste Version wirklich, um tägliche Nutzung zu erreichen?',
        createdAt: baseTime + 1000 * 60 * 3,
        status: 'active',
      },
      n_b1_m: {
        id: 'n_b1_m',
        parentId: 'n_b1_u',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: `Damit Pendler die App wirklich **jeden Morgen** öffnen, zählen drei Dinge:

- **Echtzeit-Störungs-Umleitung**: Push-Hinweis 15 Minuten vor Abfahrt, falls Bus/Bahn ausfällt, inklusive direkter Rad- oder Sharing-Alternative.
- **1-Tap-Heimweg-Widget**: Kein Suchen — ein Tipp zeigt die schnellste aktuelle Verbindung nach Hause oder ins Büro.
- **Deutschlandticket-Integration**: Transparente Anzeige, welche Teilstrecken bereits abgedeckt sind und welche Zusatzkosten entstehen.

Sollen wir als Nächstes die **technische Datenanbindung (GTFS-RT)** oder das **Monetarisierungsmodell** ausarbeiten?`,
        createdAt: baseTime + 1000 * 60 * 4,
        status: 'active',
      },

      // Sub-Branch 1A: GTFS-RT Architektur
      n_b1_sub1_u: {
        id: 'n_b1_sub1_u',
        parentId: 'n_b1_m',
        role: 'user',
        isBranchStart: true,
        branchLabel: 'GTFS-RT & Daten',
        content:
          'Zeig mir eine schlanke Architektur für die Echtzeit-ÖPNV-Daten (GTFS-RT + DELFI) und wie wir Latenz unter 200 ms halten.',
        createdAt: baseTime + 1000 * 60 * 7,
        status: 'active',
      },
      n_b1_sub1_m: {
        id: 'n_b1_sub1_m',
        parentId: 'n_b1_sub1_u',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: `Eine robuste, schlanke Architektur für regionale Echtzeitdaten:

| Schicht | Technologie | Aufgabe |
| --- | --- | --- |
| Ingest-Worker | Node.js / Go Poller (15s Takt) | Liest DELFI-GTFS-RT Protobuf-Feeds & GBFS-Sharing-Feeds |
| Hot-Cache | Redis (Geo-Index + Hashes) | Speichert aktuelle Verspätungen & freie Räder im RAM (< 15 ms) |
| Routing-Engine | OpenTripPlanner 2 / Motis | Berechnet multimodale Routen aus statischem GTFS + Live-Overlay |
| API-Edge | REST + SSE Updates | Streamt nur betroffene Linien-Deltas an aktive Clients |

**Latenz-Tipp**: Vorberechnete Pendler-Korridore (Wohnort → Arbeitsort) alle 30 Sekunden im Edge-Cache aktualisieren — so antwortet das Morgen-Widget in unter 80 ms.`,
        createdAt: baseTime + 1000 * 60 * 8,
        status: 'active',
      },

      // Sub-Branch 1B: Monetarisierung
      n_b1_sub2_u: {
        id: 'n_b1_sub2_u',
        parentId: 'n_b1_m',
        role: 'user',
        isBranchStart: true,
        branchLabel: 'Monetarisierung',
        content:
          'Wie finanzieren wir den Pendler-Kompass nachhaltig, ohne die kostenlose Kernfunktion mit Werbung zu überladen?',
        createdAt: baseTime + 1000 * 60 * 9,
        status: 'active',
      },
      n_b1_sub2_m: {
        id: 'n_b1_sub2_m',
        parentId: 'n_b1_sub2_u',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: `Drei werbefreie Erlössäulen, die sich gut kombinieren lassen:

1. **White-Label-Lizenz für Stadtwerke**: Regionale Verkehrsbetriebe sparen sich eine eigene App-Entwicklung (monatliche SaaS-Gebühr pro Stadt).
2. **Buchungs-Provision (Affiliate/API)**: 5–8 % Provision bei integrierter Buchung von Carsharing, E-Scootern oder Taxi-Anschlüssen.
3. **Pro-Abo (2,99 €/Monat)**: Kalender-Synchronisation, automatische CO₂-Auswertung und prädiktive Verspätungswarnungen.`,
        createdAt: baseTime + 1000 * 60 * 10,
        status: 'active',
      },

      // Branch 2: B2B Mobilitätsbudget
      n_b2_u: {
        id: 'n_b2_u',
        parentId: 'n_root_m1',
        role: 'user',
        isBranchStart: true,
        branchLabel: 'B2B-Budget',
        content:
          'Wie sieht dagegen der Go-to-Market für Richtung 2 (B2B-Mobilitätsbudget) aus? Wer entscheidet im Mittelstand?',
        createdAt: baseTime + 1000 * 60 * 5,
        status: 'active',
      },
      n_b2_m: {
        id: 'n_b2_m',
        parentId: 'n_b2_u',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: `Im deutschen Mittelstand (50–500 Mitarbeitende) läuft die Entscheidung meist über ein Duo:

- **HR / People Operations** sucht ein attraktives Employer-Branding-Benefit neben dem Deutschlandticket.
- **Finanzbuchhaltung / Steuerberatung** verlangt **DATEV-kompatible** monatliche Sammelbelege und klare steuerfreie Sachbezugs-Grenzen (50 €-Freigrenze / § 3 Nr. 15 EStG).

**Schnellster Einstieg**: Ein 90-Tage-Pilot mit 20 Mitarbeitenden, kostenfreier DATEV-Export-Vorschau und klarem Vergleich gegen Dienstwagen-Kosten.`,
        createdAt: baseTime + 1000 * 60 * 6,
        status: 'active',
      },

      // Branch 3: Peer-to-Peer Carsharing (Marked as abandoned / abgebrochen to demonstrate stopping a branch!)
      n_b3_u: {
        id: 'n_b3_u',
        parentId: 'n_root_m1',
        role: 'user',
        isBranchStart: true,
        branchLabel: 'P2P-Carsharing',
        content:
          'Was sind die größten Risiken bei Richtung 3 (Nachbarschafts-Carsharing) in den ersten 6 Monaten?',
        createdAt: baseTime + 1000 * 60 * 11,
        status: 'active',
      },
      n_b3_m: {
        id: 'n_b3_m',
        parentId: 'n_b3_u',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: `Die drei größten Hürden für P2P-Carsharing im MVP:

- **Versicherungs-Compliance**: Eigene Flotten-Zusatzversicherung pro Fahrt nötig, da reguläre KFZ-Policen gewerbliche/fremde Nutzung ausschließen.
- **Hardware-Kosten**: Telematik-Boxen für schlüssellose Übergabe kosten 180–300 € pro Fahrzeug inkl. Einbau.
- **Henne-Ei-Liquidität**: In mittelgroßen Städten bricht die Nutzung ab, sobald im Umkreis von 500 m kein verfügbares Auto steht.

*Fazit*: Für ein schlankes MVP sehr kapitalintensiv im Vergleich zu Pendler-Kompass oder B2B-Budget.`,
        createdAt: baseTime + 1000 * 60 * 12,
        status: 'abandoned',
      },
    },
  };

  const poShenLohInteractiveApp = String.raw`<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Interaktive Po-Shen-Loh-Visualisierung</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 18px 20px 22px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #1e293b;
      background: #ffffff;
    }
    .top {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    .title { font-size: 20px; font-weight: 700; margin: 0; color: #0f172a; }
    .subtitle { font-size: 13px; color: #64748b; margin-top: 3px; }
    .presets { display: flex; flex-wrap: wrap; gap: 8px; }
    .preset-btn {
      border: 0;
      border-radius: 999px;
      padding: 8px 14px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      background: #f1f5f9;
      color: #334155;
      transition: all 0.15s ease;
    }
    .preset-btn:hover { background: #e2e8f0; }
    .preset-btn.active { background: #0f172a; color: #ffffff; }
    .panel {
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      background: #ffffff;
      overflow: hidden;
    }
    .panel-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid #f1f5f9;
      background: #fafcff;
    }
    .eq-group { display: flex; align-items: center; gap: 10px; }
    .eq-label { font-size: 11px; font-weight: 600; letter-spacing: 0.04em; color: #64748b; }
    .eq-pill {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 14px;
      font-weight: 600;
      color: #0f172a;
      background: #f1f5f9;
      padding: 5px 12px;
      border-radius: 9px;
    }
    .legend { display: flex; align-items: center; gap: 14px; font-size: 12px; color: #475569; }
    .dot { display: inline-block; width: 9px; height: 9px; border-radius: 999px; margin-right: 5px; vertical-align: middle; }
    .canvas-wrap { position: relative; width: 100%; height: 310px; }
    canvas { display: block; width: 100%; height: 100%; }
    .controls {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 12px;
      padding: 12px 16px;
      border-top: 1px solid #f1f5f9;
      background: #f8fafc;
    }
    .ctrl label {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      font-weight: 600;
      color: #334155;
      margin-bottom: 4px;
    }
    .ctrl input[type="range"] { width: 100%; accent-color: #2563eb; cursor: pointer; }
    .stats {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      font-size: 12.5px;
      color: #334155;
    }
    .badge {
      padding: 4px 10px;
      border-radius: 8px;
      font-weight: 600;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
    }
    .badge-m { background: #e0e7ff; color: #3730a3; }
    .badge-u { background: #ffedd5; color: #c2410c; }
    .badge-r { background: #dcfce7; color: #15803d; }
  </style>
</head>
<body>
  <div class="top">
    <div>
      <h1 class="title">Po-Shen-Loh-Methode</h1>
      <div class="subtitle">Geometrische Symmetrie quadratischer Gleichungen interaktiv erleben</div>
    </div>
    <div class="presets">
      <button type="button" class="preset-btn active" data-b="-6" data-c="5">Zwei reelle Nullstellen</button>
      <button type="button" class="preset-btn" data-b="-6" data-c="9">Eine doppelte Nullstelle</button>
      <button type="button" class="preset-btn" data-b="-6" data-c="13">Komplexe Lösungen</button>
    </div>
  </div>

  <div class="panel">
    <div class="panel-bar">
      <div class="eq-group">
        <span class="eq-label">FUNKTIONSGLEICHUNG</span>
        <span class="eq-pill" id="eqText">f(x) = x² - 6x + 5</span>
      </div>
      <div class="legend">
        <span><span class="dot" style="background:#6366f1"></span>Mittelpunkt m</span>
        <span><span class="dot" style="background:#f97316"></span>Abstand u</span>
        <span><span class="dot" style="background:#22c55e"></span>Nullstellen</span>
      </div>
    </div>

    <div class="canvas-wrap">
      <canvas id="graph"></canvas>
    </div>

    <div class="controls">
      <div class="ctrl">
        <label><span>Koeffizient b</span><span id="bVal">-6</span></label>
        <input id="bSlider" type="range" min="-12" max="12" step="1" value="-6" />
      </div>
      <div class="ctrl">
        <label><span>Koeffizient c</span><span id="cVal">5</span></label>
        <input id="cSlider" type="range" min="-10" max="20" step="1" value="5" />
      </div>
      <div class="stats" id="stats"></div>
    </div>
  </div>

  <script>
    const canvas = document.getElementById('graph');
    const ctx = canvas.getContext('2d');
    const bSlider = document.getElementById('bSlider');
    const cSlider = document.getElementById('cSlider');
    const bVal = document.getElementById('bVal');
    const cVal = document.getElementById('cVal');
    const eqText = document.getElementById('eqText');
    const statsEl = document.getElementById('stats');
    const presetBtns = Array.from(document.querySelectorAll('.preset-btn'));

    function fmtNum(v) {
      return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.00$/, '');
    }

    function formatEquation(b, c) {
      const bPart = b === 0 ? '' : b > 0 ? ' + ' + b + 'x' : ' - ' + Math.abs(b) + 'x';
      const cPart = c === 0 ? '' : c > 0 ? ' + ' + c : ' - ' + Math.abs(c);
      return 'f(x) = x²' + bPart + cPart;
    }

    function draw() {
      const b = Number(bSlider.value);
      const c = Number(cSlider.value);
      bVal.textContent = String(b);
      cVal.textContent = String(c);
      eqText.textContent = formatEquation(b, c);

      const m = -b / 2;
      const u2 = m * m - c;

      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const W = rect.width;
      const H = rect.height;
      const xMin = m - 10;
      const xMax = m + 10;
      const yMin = -6;
      const yMax = 18;
      const toX = (x) => ((x - xMin) / (xMax - xMin)) * W;
      const toY = (y) => H - ((y - yMin) / (yMax - yMin)) * H;

      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);

      // Grid
      ctx.strokeStyle = '#f1f5f9';
      ctx.lineWidth = 1;
      for (let gx = Math.ceil(xMin); gx <= Math.floor(xMax); gx++) {
        const px = toX(gx);
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
      }
      for (let gy = Math.ceil(yMin); gy <= Math.floor(yMax); gy += 2) {
        const py = toY(gy);
        ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke();
      }

      // Axes
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1.4;
      const y0 = toY(0);
      const x0 = toX(0);
      ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(W, y0); ctx.stroke();
      if (x0 >= 0 && x0 <= W) {
        ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x0, H); ctx.stroke();
      }

      // Axis ticks
      ctx.fillStyle = '#94a3b8';
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      for (let gx = Math.ceil(xMin); gx <= Math.floor(xMax); gx++) {
        if (gx === 0) continue;
        ctx.fillText(String(gx), toX(gx), Math.min(H - 6, y0 + 14));
      }

      // Symmetry line x = m
      const xm = toX(m);
      ctx.save();
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 1.7;
      ctx.setLineDash([5, 5]);
      ctx.beginPath(); ctx.moveTo(xm, 14); ctx.lineTo(xm, H - 10); ctx.stroke();
      ctx.restore();

      // Midpoint badge
      const mLabel = 'm = ' + fmtNum(m);
      ctx.font = '600 12px system-ui, sans-serif';
      const mW = ctx.measureText(mLabel).width + 16;
      ctx.fillStyle = '#e0e7ff';
      ctx.beginPath();
      ctx.roundRect(xm - mW / 2, 12, mW, 24, 8);
      ctx.fill();
      ctx.fillStyle = '#3730a3';
      ctx.textAlign = 'center';
      ctx.fillText(mLabel, xm, 28);

      // Parabola f(x) = x^2 + bx + c
      ctx.strokeStyle = '#1d4ed8';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 320; i++) {
        const x = xMin + (i / 320) * (xMax - xMin);
        const y = x * x + b * x + c;
        const px = toX(x);
        const py = toY(y);
        if (py < -80 || py > H + 80) { started = false; continue; }
        if (!started) { ctx.moveTo(px, py); started = true; }
        else { ctx.lineTo(px, py); }
      }
      ctx.stroke();

      if (u2 >= 0) {
        const u = Math.sqrt(u2);
        const r1 = m - u;
        const r2 = m + u;

        if (u > 0.01) {
          // -u and +u arrows above x-axis
          const arrowY = y0 - 18;
          ctx.strokeStyle = '#f97316';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(toX(r1) + 4, arrowY);
          ctx.lineTo(toX(r2) - 4, arrowY);
          ctx.stroke();

          ctx.fillStyle = '#fff7ed';
          ctx.strokeStyle = '#fed7aa';
          const tag = '-u (-' + fmtNum(u) + ')   +u (+' + fmtNum(u) + ')';
          const tw = ctx.measureText(tag).width + 16;
          ctx.beginPath();
          ctx.roundRect(xm - tw / 2, arrowY - 28, tw, 22, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#c2410c';
          ctx.fillText(tag, xm, arrowY - 13);
        }

        // Green root points
        for (const r of u > 0.01 ? [r1, r2] : [m]) {
          ctx.fillStyle = '#22c55e';
          ctx.beginPath();
          ctx.arc(toX(r), y0, 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        statsEl.innerHTML =
          '<span class="badge badge-m">m = ' + fmtNum(m) + '</span>' +
          '<span class="badge badge-u">u = ' + fmtNum(u) + '</span>' +
          '<span class="badge badge-r">' +
          (u > 0.001
            ? 'x₁ = ' + fmtNum(r1) + ', x₂ = ' + fmtNum(r2)
            : 'Doppelte Nullstelle: x = ' + fmtNum(m)) +
          '</span>';
      } else {
        const imag = Math.sqrt(-u2);
        const vy = m * m + b * m + c;
        ctx.fillStyle = '#8b5cf6';
        ctx.beginPath();
        ctx.arc(xm, toY(vy), 6, 0, Math.PI * 2);
        ctx.fill();

        statsEl.innerHTML =
          '<span class="badge badge-m">m = ' + fmtNum(m) + '</span>' +
          '<span class="badge badge-u">u² = ' + fmtNum(u2) + ' &lt; 0</span>' +
          '<span class="badge badge-r">x = ' + fmtNum(m) + ' ± ' + fmtNum(imag) + 'i</span>';
      }
    }

    presetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        presetBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        bSlider.value = btn.dataset.b;
        cSlider.value = btn.dataset.c;
        draw();
      });
    });
    bSlider.addEventListener('input', () => {
      presetBtns.forEach((b) => b.classList.remove('active'));
      draw();
    });
    cSlider.addEventListener('input', () => {
      presetBtns.forEach((b) => b.classList.remove('active'));
      draw();
    });
    window.addEventListener('resize', draw);
    draw();
  </script>
</body>
</html>`;

  const mathInteractiveChat: Conversation = {
    id: 'chat_seed_poshen_math',
    title: 'Mathematik: Po-Shen-Loh & Interaktive Grafik',
    createdAt: baseTime - 1000 * 60 * 30,
    updatedAt: baseTime - 1000 * 60 * 10,
    model: 'gemini-3.1-flash-lite',
    presetId: 'flash-lite-instant',
    contextMode: 'compact',
    rootIds: ['n_math_u1'],
    activeNodeId: 'n_math_m2',
    nodes: {
      n_math_u1: {
        id: 'n_math_u1',
        parentId: null,
        role: 'user',
        content: 'Erkläre die Po-Shen-Loh-Methode mit mathematischen Formeln und einem Beispiel.',
        createdAt: baseTime - 1000 * 60 * 30,
        status: 'active',
      },
      n_math_m1: {
        id: 'n_math_m1',
        parentId: 'n_math_u1',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: String.raw`Die **Po-Shen-Loh-Methode** (oft kurz *Po-Shen-Methode* genannt) ist ein moderner, intuitiver Lösungsweg für quadratische Gleichungen der Form $x^2 + bx + c = 0$, der ohne das Auswendiglernen der klassischen Mitternachts- oder $p$-$q$-Formel auskommt.

Der Mathematiker Po-Shen Loh (Carnegie Mellon University) machte diesen Ansatz 2019 populär, da er auf der **Symmetrie einer Parabel** statt auf algebraischem Umformen beruht.

### Die Grundidee: Symmetrie der Nullstellen

Nach dem Satz von Vieta lassen sich die beiden Nullstellen $x_1$ und $x_2$ einer normierten quadratischen Gleichung $x^2 + bx + c = 0$ durch zwei Bedingungen beschreiben:

- **Summe:** $x_1 + x_2 = -b$
- **Produkt:** $x_1 \cdot x_2 = c$

Da eine Parabel achsensymmetrisch ist, liegen ihre beiden Nullstellen genau gleich weit links und rechts vom Scheitelpunkt. Der Mittelwert (die Mitte) der beiden Nullstellen ist immer $-\frac{b}{2}$.

Jede Nullstelle lässt sich daher als **Mittelwert plus/minus einen unbekannten Abstand $u$** schreiben:

$$
x_1 = -\frac{b}{2} - u \quad \text{und} \quad x_2 = -\frac{b}{2} + u
$$

### Schritt-für-Schritt-Anleitung mit Beispiel

Lösen wir die Gleichung: $x^2 - 8x + 12 = 0$ (hier ist $b = -8$ und $c = 12$).

1. **Mittelwert bestimmen:**  
   Die Summe der Nullstellen muss $-b = 8$ sein. Der Durchschnitt (die Symmetrieachse) liegt genau bei der Hälfte:

   $$
   m = -\frac{b}{2} = \frac{8}{2} = 4
   $$

2. **Nullstellen mit Abstand $u$ ansetzen:**  
   Die beiden Lösungen müssen also die Form $4 - u$ und $4 + u$ haben.

3. **In die Produkt-Bedingung einsetzen:**  
   Das Produkt der beiden Nullstellen muss $c = 12$ ergeben:

   $$
   (4 - u) \cdot (4 + u) = 12
   $$

4. **Mit der 3. Binomischen Formel nach $u$ auflösen:**

   $$
   4^2 - u^2 = 12
   $$

   $$
   16 - u^2 = 12
   $$

   $$
   u^2 = 4 \implies u = 2
   $$

   *(das Vorzeichen spielt hier keine Rolle, da $\pm u$ bereits im Ansatz steckt)*

5. **Lösungen berechnen:**

   $$
   x_1 = 4 - 2 = 2
   $$

   $$
   x_2 = 4 + 2 = 6
   $$

### Vorteile der Methode

- **Kein Raten nötig:** Bei Vieta muss man oft mühsam Zahlenpaare durchprobieren. Hier führt der Weg direkt zu einer simplen Gleichung für $u^2$.
- **Funktioniert immer:** Auch bei krummen Zahlen, Brüchen oder komplexen Lösungen (wenn $u^2$ negativ wird, zieht man einfach die Wurzel aus der negativen Zahl mit $i$) greift exakt dasselbe Prinzip.
- **Vorfaktor $a \neq 1$:** Steht vor dem $x^2$ eine Zahl (z. B. $2x^2 - 16x + 24 = 0$), teilt man die gesamte Gleichung im ersten Schritt einfach durch $a$.

**Soll ich dir zeigen, wie die Methode bei komplexen Lösungen oder einem Vorfaktor funktioniert?**

[Yes](#folio-prompt:Yes)`,
        createdAt: baseTime - 1000 * 60 * 28,
        status: 'active',
      },
      n_math_u2: {
        id: 'n_math_u2',
        parentId: 'n_math_m1',
        role: 'user',
        content:
          'Erstelle mir dazu eine interaktive Web-Anwendung, mit der ich die Parabel, den Mittelpunkt m, den Abstand u und komplexe Lösungen visuell erforschen kann.',
        createdAt: baseTime - 1000 * 60 * 20,
        status: 'active',
      },
      n_math_m2: {
        id: 'n_math_m2',
        parentId: 'n_math_u2',
        role: 'model',
        model: 'gemini-4-hydrogen',
        content: `\`\`\`folio-app\n<!-- folio-title: Interaktive Po-Shen-Loh-Visualisierung -->\n${poShenLohInteractiveApp}\n\`\`\`\n\n` +
          String.raw`Mit dieser interaktiven Visualisierung kannst du die **Po-Shen-Loh-Methode** direkt erforschen:

- Wechsle oben zwischen **Zwei reelle Nullstellen**, **Eine doppelte Nullstelle** und **Komplexe Lösungen**.
- Verschiebe die Regler für $b$ und $c$, um live zu sehen, wie sich die Symmetrieachse $m = -\frac{b}{2}$ und der Abstand $u = \sqrt{m^2 - c}$ geometrisch verhalten.

**Möchtest du eine weitere Visualisierung für Gleichungen mit Vorfaktor $a \neq 1$ testen?**

[Ja](#folio-prompt:Ja)`,
        createdAt: baseTime - 1000 * 60 * 18,
        status: 'active',
      },
    },
  };

  return [strategyChat, mathInteractiveChat];
}

export const STARTER_PROMPTS = [
  {
    title: 'Architektur vergleichen',
    prompt:
      'Vergleiche drei verschiedene Ansätze für eine Echtzeit-Benachrichtigungsarchitektur (WebSockets, SSE, Polling) für 50.000 Nutzer.',
  },
  {
    title: 'Ideen verzweigen',
    prompt:
      'Gib mir 3 völlig unterschiedliche Konzeptrichtungen für ein interaktives Lernspiel über Klimasysteme — ich möchte danach jede Richtung als eigenen Branch vertiefen.',
  },
  {
    title: 'Code-Review & Alternativen',
    prompt:
      'Erkläre mir die Vor- und Nachteile von Optimistic UI Updates in React und zeige zwei verschiedene Implementierungsmuster.',
  },
];

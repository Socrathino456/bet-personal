# Bet Personal — PWA Cuantitativa de Apuestas Deportivas

**Bet Personal** es una Progressive Web App (**PWA**) móvil construida con **Next.js (App Router)**, **TypeScript** y **Tailwind CSS**, diseñada para operar desde el celular con una sola mano y desplegarse sin fricción en **Vercel**.

Combina gestión disciplinada de **bankroll**, escaneo diario de partidos (Fútbol y NBA ajustados a `America/Lima`, UTC-5), verificación de cuotas en **Betano**, detección matemática de **Value Bets (EV+)** y generación automática de **3 tickets mediante Criterio de Kelly fraccionado**.

---

## Funcionalidades Principales

1. **Gestión de Saldo (Bankroll) y Perfil de Riesgo** (`/`):
   - Configuración rápida de saldo en **PEN (S/)** o **USD ($)** y modo **Simulación (Paper Betting)** vs **Real**.
   - Perfiles **Conservador**, **Moderado** y **Agresivo** con cálculo automático de unidad base (*stake*) y tope máximo diario.
   - Monitor de **Stop-Loss y Stop-Win Diario** con alertas visuales en toda la app.
2. **Escáner de Partidos del Día y Cuotas Betano** (`/matches`):
   - Agrupación por **deporte** (Fútbol y NBA) y **liga**, con hora local (`America/Lima`), racha de últimos 5 partidos y resumen H2H.
   - Buscador y filtros por deporte, liga, **Solo Betano** y **EV+**.
   - Badge de disponibilidad (**Disponible en Betano** / **No listado en Betano**) y mercados ordenados por probabilidad estimada (`h2h`, `totals`, `spreads`).
3. **Motor Estadístico + 3 Tickets con Kelly Fraccionado + Calculadora** (`/tickets`):
   - **Ticket A — Seguras (Simples):** 2 a 3 apuestas individuales de alta probabilidad.
   - **Ticket B — Combinada Balanceada:** parlay de 2 a 3 selecciones no correlacionadas con riesgo controlado.
   - **Ticket C — Valor / Retorno Alto:** selección individual EV+ con menor stake y mayor asimetría matemática.
   - **Calculadora Rápida de Combinadas:** añade o quita cuotas de Betano y recalcula cuota total, EV y ganancia neta al instante.
4. **Historial, ROI y Rendimiento por Liga** (`/history`):
   - Registro con un toque desde cada ticket y liquidación rápida (*Ganada*, *Perdida*, *Nula*) que actualiza el saldo automáticamente.
   - Gráfico SVG de evolución del bankroll, ROI (%), tasa de acierto y desglose por liga.
5. **Modo Datos de Prueba (Mock Mode) Automático**:
   - Si todavía no cargas tus API keys en Vercel, la app activa automáticamente una cartelera realista del día para probar todas las pantallas al instante.

---

## Estructura del Repositorio

```text
bet-personal/
├── public/icons/                    # Íconos PWA (SVG, 192px, 512px, Apple Touch)
├── src/
│   ├── app/
│   │   ├── manifest.ts              # Manifiesto PWA (standalone, portrait, modo oscuro)
│   │   ├── layout.tsx               # Viewport móvil, appleWebApp y Provider global
│   │   ├── page.tsx                 # Dashboard: Saldo, Stop-Loss/Win y resumen diario
│   │   ├── matches/page.tsx         # Partidos de hoy por liga + cuotas Betano
│   │   ├── tickets/page.tsx         # 3 Tickets sugeridos + Calculadora de combinadas
│   │   ├── history/page.tsx         # Historial, ROI, gráfico y acierto por liga
│   │   └── api/
│   │       ├── matches/route.ts     # GET /api/matches (caché 15 min + fallback mock)
│   │       └── odds/route.ts        # GET /api/odds (Betano via The Odds API + fallback mock)
│   ├── components/
│   │   └── AppShell.tsx             # Header fijo, alertas Stop-Loss/Win y bottom tab bar
│   ├── hooks/
│   │   └── useBetStore.tsx          # Persistencia en localStorage y estado global tipado
│   ├── lib/
│   │   ├── engine/
│   │   │   ├── probabilityEngine.ts # Modelo Poisson (Fútbol) y Normal (NBA) + EV+
│   │   │   └── ticketBuilder.ts     # Kelly fraccionado, 3 tickets y calculadora
│   │   ├── formatters.ts            # Moneda (PEN/USD), zona horaria America/Lima
│   │   └── mockData.ts              # Cartelera realista del día y cuotas Betano de prueba
│   └── types/
│       └── betting.ts               # Tipos TypeScript del dominio
├── .env.example
└── package.json
```

---

## Inicio Rápido Local

```bash
# 1. Instalar dependencias
npm install

# 2. (Opcional) Copiar variables de entorno
cp .env.example .env.local

# 3. Levantar en desarrollo
npm run dev

# 4. Verificar build de producción (igual que Vercel)
npm run build
```

---

## Despliegue en Vercel desde GitHub

1. Sube el repositorio **`bet-personal`** a tu cuenta de GitHub.
2. Ingresa a [vercel.com/new](https://vercel.com/new) e importa el repositorio **`bet-personal`**.
3. Framework Preset: **Next.js** (se detecta automáticamente).
4. En **Environment Variables**, agrega las llaves del servidor (sin prefijo `NEXT_PUBLIC_`):
   - `THE_ODDS_API_KEY`: Tu API key de [The Odds API](https://the-odds-api.com/) para cuotas en vivo de Betano (`bookmakers=betano`).
   - `API_FOOTBALL_KEY`: Tu API key de [API-Football](https://www.api-football.com/) para los partidos programados del día.
   - *(Opcional)* Puedes dejar ambas vacías en el primer despliegue: **Mock Mode** se activará automáticamente.
5. Haz clic en **Deploy**. Cada `git push` a `main` desplegará automáticamente.

> Todas las llamadas externas en `src/app/api/matches` y `src/app/api/odds` usan caché de servidor de **15 minutos** (`next: { revalidate: 900 }`) para proteger el límite gratuito de las APIs.

---

## Instalar Bet Personal como App en tu Celular (PWA)

### Android (Google Chrome)
1. Abre la URL de tu despliegue en Vercel (`https://bet-personal.vercel.app`) desde **Chrome**.
2. Toca el menú **⋮** (esquina superior derecha) y selecciona **"Instalar aplicación"** o **"Añadir a pantalla de inicio"**.
3. Confirma **Instalar**: la app aparecerá en tu pantalla principal y se abrirá a pantalla completa sin barra del navegador.

### iPhone / iOS (Safari)
1. Abre la URL de tu despliegue en **Safari**.
2. Toca el botón **Compartir** (cuadro con flecha hacia arriba en la barra inferior).
3. Desliza y toca **"Añadir a pantalla de inicio"** (*Add to Home Screen*) y luego **Añadir**.
4. Ábrela desde el ícono **BetPersonal** para usarla en modo nativo oscuro.

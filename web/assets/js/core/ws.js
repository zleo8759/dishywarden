// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * DishyWarden WebSocket — single persistent connection to /ws with exponential
 * backoff reconnection. Frames are {type, data} JSON; subscribers register
 * per-type handlers via on(type, fn) which returns an unsubscribe function.
 */
const WS = (() => {
  let ws = null;
  let reopenTimer = null;
  let backoff = 1000; // starts at 1 s, capped at 15 s
  const MAX_BACKOFF = 15_000;
  const handlers = {};

  function connect() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = proto + '://' + location.host + '/ws';

    try {
      ws = new WebSocket(url);
    } catch (e) {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      backoff = 1000; // reset on successful connection
      console.log('[ws] connected');
    };

    ws.onmessage = (ev) => {
      let frame;
      try {
        frame = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      if (!frame || !frame.type) return;
      const fns = handlers[frame.type];
      if (fns)
        fns.forEach((fn) => {
          try {
            // The frame itself comes second: metric frames carry groupId.
            fn(frame.data, frame);
          } catch (e) {
            console.error('[ws] handler error', frame.type, e);
          }
        });
    };

    ws.onclose = () => {
      console.log('[ws] closed');
      scheduleReconnect();
    };
    ws.onerror = () => {
      /* onclose fires next */
    };
  }

  function scheduleReconnect() {
    if (reopenTimer) return;
    reopenTimer = setTimeout(() => {
      reopenTimer = null;
      backoff = Math.min(backoff * 1.5, MAX_BACKOFF);
      connect();
    }, backoff);
  }

  function on(type, fn) {
    if (!handlers[type]) handlers[type] = [];
    handlers[type].push(fn);
    return () => {
      handlers[type] = handlers[type].filter((f) => f !== fn);
    };
  }

  return { connect, on };
})();

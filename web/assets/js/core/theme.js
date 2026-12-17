// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * DishyWarden theme — dark/light toggle persisted in localStorage.
 * Exposed as an Alpine.js store: this.$store.theme.mode, .toggle()
 */
document.addEventListener('alpine:init', () => {
  Alpine.store('theme', {
    mode: localStorage.getItem('sl-theme') || 'dark',

    toggle() {
      this.mode = this.mode === 'dark' ? 'light' : 'dark';
      this.apply();
    },

    apply() {
      document.documentElement.setAttribute('data-theme', this.mode);
      localStorage.setItem('sl-theme', this.mode);
    },

    init() {
      if (!localStorage.getItem('sl-theme')) {
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        this.mode = prefersDark ? 'dark' : 'light';
      }
      this.apply();
    },
  });
});

// Apply immediately (before Alpine boots) to prevent FOUC
(function () {
  const stored = localStorage.getItem('sl-theme');
  const mode =
    stored || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', mode);
})();

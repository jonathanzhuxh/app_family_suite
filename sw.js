'use strict';

importScripts('/shared/sw-core.js?v=1');

self.initShellServiceWorker({
  cacheName: 'family-hub-shell-v13',
  cachePrefix: 'family-hub-shell-',
  allowPrefixes: ['/'],
  denyFamilyPrefix: false,
  immutablePrefixes: ['/vendor/'],
  fallbackToRoot: false,
  shellUrls: [
    './',
    './index.html',
    './manifest.webmanifest',
    './assets/family-icon.svg',
    './assets/home.css',
    './shared/style.css',
    './shared/family-shell.css',
    './shared/family-ui.css',
    './shared/shell-base.css',
    './shared/family-ui.js',
    './shared/app.js',
    './shared/routes.js',
    './shared/routes-core.js',
    './shared/vault.js',
    './shared/session.js',
    './shared/vault-store.js',
    './shared/vault-store-core.js',
    './shared/write-token.js',
    './shared/family-db.js',
    './shared/family-export.js',
    './shared/suite-bootstrap.js',
    './vendor/sql-wasm.js',
    './vendor/sql-wasm.wasm',
  ],
});

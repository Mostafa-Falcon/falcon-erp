'use client';

import { useEffect } from 'react';

const RELOAD_GUARD_KEY = 'falcon_pwa_controller_reload';

export function PwaRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    let disposed = false;
    let refreshing = false;
    if (sessionStorage.getItem(RELOAD_GUARD_KEY) === '1') sessionStorage.removeItem(RELOAD_GUARD_KEY);

    const activateWaitingWorker = (registration: ServiceWorkerRegistration) => {
      if (registration.waiting && navigator.serviceWorker.controller) {
        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    };

    const checkForUpdate = async (registration: ServiceWorkerRegistration) => {
      if (disposed || !navigator.onLine) return;
      try {
        await registration.update();
        activateWaitingWorker(registration);
      } catch (error) {
        console.warn('[PWA] Update check deferred:', error);
      }
    };

    const onControllerChange = () => {
      if (refreshing || disposed) return;
      refreshing = true;
      // A single reload ensures the new app shell is paired with the active worker.
      if (sessionStorage.getItem(RELOAD_GUARD_KEY) !== '1') {
        sessionStorage.setItem(RELOAD_GUARD_KEY, '1');
        window.location.reload();
      } else {
        sessionStorage.removeItem(RELOAD_GUARD_KEY);
      }
    };

    let registrationRef: ServiceWorkerRegistration | null = null;
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        if (disposed) return;
        registrationRef = registration;
        activateWaitingWorker(registration);
        void checkForUpdate(registration);
      })
      .catch((error) => console.warn('[PWA] Registration notice:', error));

    const onFocus = () => { if (registrationRef) void checkForUpdate(registrationRef); };
    const onOnline = () => { if (registrationRef) void checkForUpdate(registrationRef); };
    const onIdentityChanged = () => { if (registrationRef) void checkForUpdate(registrationRef); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    window.addEventListener('falcon:identity-changed', onIdentityChanged);

    return () => {
      disposed = true;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('falcon:identity-changed', onIdentityChanged);
    };
  }, []);

  return null;
}

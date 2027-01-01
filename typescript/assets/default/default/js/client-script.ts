/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Reference the entry style files, relative to the compiled js output file.
// This is needed for webpack to generate the compiled styles.
import '../../../styles/style.scss';
// import "../../../styles/default.css";

// Type-only import. The runtime value is loaded lazily below so the entry chunk
// stays free of jsonata/lodash/luxon/marked etc. The Angular form app is the
// only consumer and already awaits this getter.
import type { FormValidatorDefinition } from '@researchdatabox/sails-ng-common';

// The page owns the deployment prefix; keep lazy chunks under that prefix.
declare let __webpack_public_path__: string;
const pageScript = document.currentScript as HTMLScriptElement | null;
if (pageScript?.dataset.redboxRoot !== undefined) {
  __webpack_public_path__ = `${pageScript.dataset.redboxRoot}/`;
}

let formValidatorDefinitionsPromise: Promise<FormValidatorDefinition[]> | undefined;

/**
 * Lazily resolve the shared form validator definitions.
 *
 * Loading sails-ng-common pulls in jsonata, lodash, luxon and the rest of the
 * validation helpers. Splitting that into a separate chunk keeps the eager
 * page-load bundle small for non-form pages and defers the cost on form pages
 * until the Angular form app actually starts building controls.
 */
export function getFormValidatorDefinitions(): Promise<FormValidatorDefinition[]> {
  if (!formValidatorDefinitionsPromise) {
    // webpackChunkName lets the lazy chunk show up with a stable filename.
    formValidatorDefinitionsPromise = import(
      /* webpackChunkName: "sails-ng-common-validators" */
      '@researchdatabox/sails-ng-common'
    )
      .then(mod => {
        const definitions = (mod as { formValidatorsSharedDefinitions?: unknown }).formValidatorsSharedDefinitions;
        if (!Array.isArray(definitions)) {
          throw new Error('Invalid form validator definitions export');
        }
        return definitions as FormValidatorDefinition[];
      })
      .catch(error => {
        formValidatorDefinitionsPromise = undefined;
        console.error('Failed to load form validator definitions', error);
        throw error;
      });
  }
  return formValidatorDefinitionsPromise;
}

function safeStorageGet(key: string): any {
  try {
    if (!window.localStorage) {
      return null;
    }
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : null;
  } catch (_err) {
    return null;
  }
}

function safeStorageSet(key: string, value: any): void {
  try {
    if (!window.localStorage) {
      return;
    }
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_err) {
    // Ignore storage failures (privacy mode/quota).
  }
}

function safeStorageRemove(key: string): void {
  try {
    if (!window.localStorage) {
      return;
    }
    localStorage.removeItem(key);
  } catch (_err) {
    // Ignore storage failures (privacy mode/quota).
  }
}

function initSystemMessage() {
  const systemMessageArea = document.getElementById('system-message-area');
  const systemMessage = document.getElementById('system-message');

  if (systemMessageArea) {
    const messageKey = systemMessageArea.getAttribute('data-system-message-key') || '';
    const messageScope = systemMessageArea.getAttribute('data-system-message-scope') || 'default';
    const dismissalHoursRaw = systemMessageArea.getAttribute('data-system-message-dismissal-hours');
    const parsedDismissalHours = dismissalHoursRaw ? Number(dismissalHoursRaw) : NaN;
    const dismissalHours = Math.max(0, isFinite(parsedDismissalHours) ? parsedDismissalHours : 8);
    const storageKey = 'systemMessageDismissal:' + messageScope;
    const dismissal = safeStorageGet(storageKey);
    const now = Date.now();
    const dismissalWindowMs = dismissalHours * 60 * 60 * 1000;
    const dismissedAt = dismissal && Number(dismissal.dismissedAt);
    const hasValidDismissal = dismissal && dismissal.key === messageKey && isFinite(dismissedAt);

    safeStorageRemove('systemMessageDismissalTime');

    if (hasValidDismissal && now - dismissedAt <= dismissalWindowMs) {
      // Remove the system message area as it takes up space even when hidden
      systemMessageArea.remove();
    } else {
      // Ensure visible on first load, when it was dismissed more than the configured window or when the message changes
      systemMessageArea.style.display = 'block';
    }
  }

  if (systemMessage) {
    systemMessage.addEventListener('closed.bs.alert', function () {
      const area = document.getElementById('system-message-area');
      if (area) {
        const messageKey = area.getAttribute('data-system-message-key') || '';
        const messageScope = area.getAttribute('data-system-message-scope') || 'default';
        const storageKey = 'systemMessageDismissal:' + messageScope;
        safeStorageSet(storageKey, { key: messageKey, dismissedAt: Date.now() });
        // Remove the system message area as it takes up space even when hidden
        area.remove();
      }
    });
  }
}

function initNavigationHighlight() {
  // Remove any pre-existing active classes from nav items
  document.querySelectorAll('li.active').forEach(function (li) {
    li.classList.remove('active');
  });

  // Helper to find the first anchor matching an exact path
  function findLinkByPath(path: string): Element | null {
    // Escape quotes and backslashes for safe selector usage
    const escapedPath = path.replace(/["\\]/g, '\\$&');
    return document.querySelector('a[href="' + escapedPath + '"]');
  }

  // Try to find and highlight the active navigation item
  let curHref = findLinkByPath(location.pathname);
  if (!curHref) {
    // Try progressively shorter paths if exact match fails
    const segments = location.pathname.split('/');
    for (let i = segments.length - 1; i > 0; i--) {
      const candidate = segments.slice(0, i).join('/');
      curHref = findLinkByPath(candidate);
      if (curHref) {
        break;
      }
    }
  }

  if (curHref) {
    const dropdown = curHref.closest('.dropdown');
    const li = curHref.closest('li');
    if (!dropdown) {
      if (li) {
        li.classList.add('nav-active-item');
      }
    } else {
      if (li) {
        li.classList.add('active');
      }
      dropdown.classList.add('nav-active-item');
    }
  }
}

document.addEventListener('DOMContentLoaded', function () {
  initSystemMessage();
  initNavigationHighlight();
});

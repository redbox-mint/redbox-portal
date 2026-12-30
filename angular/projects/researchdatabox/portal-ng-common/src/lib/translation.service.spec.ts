// Copyright (c) 2022 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.
import { from } from 'rxjs';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { APP_BASE_HREF } from '@angular/common';
import { TranslationService } from './translation.service';
import { ConfigService } from './config.service';
import { HttpClient } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { UtilityService } from './utility.service';
import { LoggerService } from './logger.service';
import { getStubConfigService } from './helper.spec';
import { I18NextPipe } from './i18next.pipe';

@Component({
  imports: [I18NextPipe],
  template: `<span [attr.aria-label]="'missing-value' | i18next: { defaultValue: '{{value}}', value: value }">{{
    'missing-value' | i18next: { defaultValue: '{{value}}', value: value }
  }}</span>`,
})
class InterpolatedTranslationHost {
  value = 'Authorized domains & emails / <strong>example</strong>';
}

describe('TranslationService testing', () => {
  let translationService: TranslationService;
  let configService: any;
  let httpTestingController: HttpTestingController;
  let httpClient: HttpClient;

  beforeEach(function () {
    configService = getStubConfigService();
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule, InterpolatedTranslationHost],
      providers: [
        {
          provide: APP_BASE_HREF,
          useValue: 'base',
        },
        {
          provide: ConfigService,
          useValue: configService,
        },
        LoggerService,
        UtilityService,
        TranslationService,
      ],
    });
    httpClient = TestBed.inject(HttpClient);
    httpTestingController = TestBed.inject(HttpTestingController);
    TestBed.inject(LoggerService);
    TestBed.inject(UtilityService);
    translationService = TestBed.inject(TranslationService);
  });

  it('renames a language with a metadata-only POST and no bundle read', async () => {
    await translationService.waitForInit();
    const result = translationService.updateLanguageDisplayName('en', 'translation', 'New English');
    await Promise.resolve();
    const request = httpTestingController.expectOne(r =>
      r.url.endsWith('/admin/translation/en/translation/display-name')
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ displayName: 'New English' });
    request.flush({ locale: 'en', namespace: 'translation', displayName: 'New English' });
    await result;
    httpTestingController.verify();
  });

  it('can initialize after a rejected config dependency is recovered', async () => {
    const dependency = spyOn(configService, 'waitForInit').and.rejectWith({ status: 403 });
    await expectAsync(translationService.waitForInit()).toBeRejected();
    dependency.and.resolveTo({});
    await translationService.waitForInit();
    expect(translationService.isInitializing()).toBeFalse();
    expect(translationService.t('key1')).toBe('value1');
  });

  it('should produce a valid translation using configService with valid config', async function () {
    const mockConfigData = {
      csrfToken: 'test',
      rootContext: 'base',
      branding: 'default',
      portal: 'rdmp',
      baseUrl: '',
      i18NextOpts: {
        lng: 'en',
        fallbackLng: 'en',
        supportedLngs: ['en'],
        ns: ['translation'],
        resources: {
          en: { translation: { key1: 'value1' } },
        },
      },
    };
    configService.getConfig = function () {
      return mockConfigData;
    };
    await translationService.waitForInit();
    expect(translationService.t('key1')).toEqual('value1');
    expect(translationService.t('missing-default-key', 'Fallback')).toEqual('Fallback');
    expect(translationService.t('missing-default-key', 'Fallback', undefined)).toEqual('Fallback');
    expect(translationService.t('missing-interpolated-key', 'Hello {{name}}', { name: 'Ada' })).toEqual('Hello Ada');
    expect(translationService.t('missing-interpolated-key', 'Hello {{name}}', { name: 'Grace' })).toEqual(
      'Hello Grace'
    );
  });

  it('should cache translations separately for different interpolation option objects', async function () {
    const mockConfigData = {
      csrfToken: 'test',
      rootContext: 'base',
      branding: 'default',
      portal: 'rdmp',
      baseUrl: '',
      i18NextOpts: {
        lng: 'en',
        fallbackLng: 'en',
        supportedLngs: ['en'],
        ns: ['translation'],
        resources: {
          en: {
            translation: {
              'dashboard-heading': 'My {{stage}} {{recordTypeName}}',
            },
          },
        },
      },
    };
    configService.getConfig = function () {
      return mockConfigData;
    };
    await translationService.waitForInit();

    expect(translationService.t('dashboard-heading', { stage: 'Draft', recordTypeName: 'Records' })).toEqual(
      'My Draft Records'
    );
    expect(
      translationService.t('dashboard-heading', { stage: 'Queued For Review', recordTypeName: 'Records' })
    ).toEqual('My Queued For Review Records');
  });

  it('leaves ampersands and slashes readable while Angular safely binds interpolated values', async () => {
    await translationService.waitForInit();
    const fixture = TestBed.createComponent(InterpolatedTranslationHost);
    fixture.detectChanges();
    const span: HTMLSpanElement = fixture.nativeElement.querySelector('span');
    expect(span.textContent).toBe(fixture.componentInstance.value);
    expect(span.getAttribute('aria-label')).toBe(fixture.componentInstance.value);
    expect(span.querySelector('strong')).toBeNull();
    expect(translationService.t('missing-date', 'From {{date}}', { date: '06/11/2026' })).toBe('From 06/11/2026');
    // HTML-rendering callers can still explicitly request i18next escaping.
    expect(
      translationService.t('missing-value', '{{value}}', {
        value: '& /',
        interpolation: { escapeValue: true },
      })
    ).toBe('&amp; /');
    fixture.destroy();
  });

  it('should create the same cache entry for equivalent option objects with different property order', async function () {
    const mockConfigData = {
      csrfToken: 'test',
      rootContext: 'base',
      branding: 'default',
      portal: 'rdmp',
      baseUrl: '',
      i18NextOpts: {
        lng: 'en',
        fallbackLng: 'en',
        supportedLngs: ['en'],
        ns: ['translation'],
        resources: {
          en: {
            translation: {
              'dashboard-heading': 'My {{stage}} {{recordTypeName}}',
            },
          },
        },
      },
    };
    configService.getConfig = function () {
      return mockConfigData;
    };
    await translationService.waitForInit();

    const firstOptions = { stage: 'Draft', recordTypeName: 'Records' };
    const secondOptions = { recordTypeName: 'Records', stage: 'Draft' };

    expect(translationService.t('dashboard-heading', firstOptions)).toEqual('My Draft Records');
    expect(translationService.t('dashboard-heading', secondOptions)).toEqual('My Draft Records');
  });

  it('should clear cached translations when the language changes', async function () {
    const mockConfigData = {
      csrfToken: 'test',
      rootContext: 'base',
      branding: 'default',
      portal: 'rdmp',
      baseUrl: '',
      i18NextOpts: {
        lng: 'en',
        fallbackLng: 'en',
        supportedLngs: ['en', 'fr'],
        ns: ['translation'],
        resources: {
          en: {
            translation: {
              'dashboard-heading': 'My {{stage}} {{recordTypeName}}',
            },
          },
          fr: {
            translation: {
              'dashboard-heading': 'Mes {{stage}} {{recordTypeName}}',
            },
          },
        },
      },
    };
    configService.getConfig = function () {
      return mockConfigData;
    };
    await translationService.waitForInit();

    const options = { stage: 'Draft', recordTypeName: 'Records' };
    expect(translationService.t('dashboard-heading', options)).toEqual('My Draft Records');

    await translationService.changeLanguage('fr');

    expect(translationService.t('dashboard-heading', options)).toEqual('Mes Draft Records');
  });

  it('should serialize circular arrays in translation cache keys', function () {
    const circularArray: unknown[] = [];
    circularArray.push(circularArray);

    expect((translationService as any).serializeTranslationCacheKeyPart(circularArray)).toEqual(
      'array:[array:[circular]]'
    );
  });

  it('should create distinct cache keys when string values contain pipe characters', function () {
    expect((translationService as any).buildTranslationCacheKey('a|string:b', undefined, undefined)).not.toEqual(
      (translationService as any).buildTranslationCacheKey('a', 'b|undefined', undefined)
    );
  });

  it('should resolve translation keys containing colon characters', async function () {
    const mockConfigData = {
      csrfToken: 'test',
      rootContext: 'base',
      branding: 'default',
      portal: 'rdmp',
      baseUrl: '',
      i18NextOpts: {
        lng: 'en',
        fallbackLng: 'en',
        supportedLngs: ['en'],
        ns: ['translation'],
        resources: {
          en: {
            translation: {
              '@dmpt-foaf:fundedBy_foaf:Agent': 'Funding source',
            },
          },
        },
      },
    };
    configService.getConfig = function () {
      return mockConfigData;
    };
    await translationService.waitForInit();
    expect(translationService.t('@dmpt-foaf:fundedBy_foaf:Agent')).toEqual('Funding source');
  });

  it('should preserve explicit empty string translations', async function () {
    const mockConfigData = {
      csrfToken: 'test',
      rootContext: 'base',
      branding: 'default',
      portal: 'rdmp',
      baseUrl: '',
      i18NextOpts: {
        lng: 'en',
        fallbackLng: 'en',
        supportedLngs: ['en'],
        ns: ['translation'],
        resources: {
          en: {
            translation: {
              '@dmpt-agls:policy_dc:identifier': '',
            },
          },
        },
      },
    };
    configService.getConfig = function () {
      return mockConfigData;
    };
    await translationService.waitForInit();
    expect(translationService.t('@dmpt-agls:policy_dc:identifier')).toEqual('');
  });

  it('should preserve explicit empty string translations even if config sets returnEmptyString false', async function () {
    const mockConfigData = {
      csrfToken: 'test',
      rootContext: 'base',
      branding: 'default',
      portal: 'rdmp',
      baseUrl: '',
      i18NextOpts: {
        lng: 'en',
        fallbackLng: 'en',
        supportedLngs: ['en'],
        ns: ['translation'],
        returnEmptyString: false,
        resources: {
          en: {
            translation: {
              '@dmpt-agls:policy_dc:identifier': '',
            },
          },
        },
      },
    };
    configService.getConfig = function () {
      return mockConfigData;
    };
    await translationService.waitForInit();
    expect(translationService.t('@dmpt-agls:policy_dc:identifier')).toEqual('');
  });

  it('should produce a valid translation using configService with default config', async function () {
    await translationService.waitForInit();
    expect(translationService.t('key1')).toEqual('value1');
  });

  afterEach(() => {
    httpTestingController.verify();
  });
});

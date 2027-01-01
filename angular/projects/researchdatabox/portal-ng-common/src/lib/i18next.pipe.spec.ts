import { Component, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TOptions } from 'i18next';
import { Subject } from 'rxjs';

import { I18NextPipe } from './i18next.pipe';
import { TranslationService } from './translation.service';

class TranslationServiceStub {
  private initializing = false;
  private translations: Record<string, string> = {};
  readonly translationChanges$ = new Subject<void>();

  setInitializing(initializing: boolean): void {
    this.initializing = initializing;
  }

  setTranslations(translations: Record<string, string>): void {
    this.translations = translations;
  }

  emitChange(): void {
    this.translationChanges$.next();
  }

  isInitializing(): boolean {
    return this.initializing;
  }

  t(key: string, defaultValueOrOptions?: string | TOptions, options?: TOptions): string {
    let value = this.translations[key] ?? key;

    const translationOptions = typeof defaultValueOrOptions === 'string' ? options : defaultValueOrOptions;
    if (!translationOptions) {
      return value;
    }

    for (const [optionKey, optionValue] of Object.entries(translationOptions)) {
      value = value.replace(`{{${optionKey}}}`, String(optionValue));
    }

    return value;
  }
}

@Component({
  standalone: true,
  imports: [I18NextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="translated">{{ key | i18next: options }}</div>`,
})
class PipeHostComponent {
  key: string | null | undefined = 'greeting';
  options?: Record<string, unknown>;
}

describe('I18NextPipe', () => {
  let translationService: TranslationServiceStub;

  beforeEach(async () => {
    translationService = new TranslationServiceStub();
    translationService.setTranslations({
      greeting: 'Hello',
      welcome: 'Welcome {{name}}',
    });

    await TestBed.configureTestingModule({
      imports: [PipeHostComponent],
      providers: [
        {
          provide: TranslationService,
          useValue: translationService,
        },
      ],
    }).compileComponents();
  });

  it('should render translated values when the translation service is ready', () => {
    const fixture = TestBed.createComponent(PipeHostComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('Hello');
  });

  it('should return the key while the translation service is still initializing', () => {
    translationService.setInitializing(true);
    const fixture = TestBed.createComponent(PipeHostComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('greeting');
  });

  it('should render a recovery default while translations are initializing', () => {
    translationService.setInitializing(true);
    const fixture = TestBed.createComponent(PipeHostComponent);
    fixture.componentInstance.key = 'admin-retry';
    fixture.componentInstance.options = { defaultValue: 'Retry' };
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('Retry');
  });

  it('should return an empty string for null or undefined keys', () => {
    const fixture = TestBed.createComponent(PipeHostComponent);
    fixture.componentInstance.key = null;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('');

    fixture.componentInstance.key = undefined;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('');
  });

  it('should pass interpolation options to the translation service', () => {
    const fixture = TestBed.createComponent(PipeHostComponent);
    fixture.componentInstance.key = 'welcome';
    fixture.componentInstance.options = { name: 'Taylor' };
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('Welcome Taylor');
  });

  it('should update the rendered value when translation changes are emitted', () => {
    const fixture = TestBed.createComponent(PipeHostComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('Hello');

    translationService.setTranslations({
      greeting: 'Bonjour',
    });
    translationService.emitChange();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.translated')?.textContent.trim()).toBe('Bonjour');
  });
});

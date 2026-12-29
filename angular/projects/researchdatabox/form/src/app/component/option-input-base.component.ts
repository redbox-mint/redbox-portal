import { FormFieldBaseComponent } from '@researchdatabox/portal-ng-common';
import { FormControl } from '@angular/forms';
import { FieldDefinitionFrame, hasOnlyDisabledChoices, isTypeFieldDefinitionName } from '@researchdatabox/sails-ng-common';
import { get as _get } from 'lodash-es';

type OptionInputConfig<TOption extends { value: string | number | boolean; disabled?: boolean }> = {
    options?: TOption[];
    tooltip?: string;
    placeholder?: string;
    /** When set, options whose value is not listed are disabled. */
    enabledOptionValues?: string[] | null;
};

export function trackRetiredChoices(
  control: FormControl<unknown>, options: () => unknown, tree = false
): void {
  Object.defineProperty(control, 'isChoiceDisabled', {
    configurable: true,
    get: () => hasOnlyDisabledChoices(control.value, options(), tree),
  });
  control.updateValueAndValidity({ emitEvent: false });
}

export abstract class OptionInputBaseComponent<
  TValue,
  TOption extends { value: string | number | boolean; disabled?: boolean },
  TConfig extends OptionInputConfig<TOption> | undefined,
  TFieldComponent extends FieldDefinitionFrame & { config?: TConfig },
> extends FormFieldBaseComponent<TValue> {
    /**
     * The config is the single source of truth for these properties, so that changes
     * applied via `setProperty` (e.g. from a form expression) are picked up by the
     * template without each component having to keep a copy in sync.
     */
    public get options(): TOption[] {
        const configOptions: unknown = _get(this.componentDefinition?.config, 'options');
        return Array.isArray(configOptions) ? configOptions as TOption[] : [];
    }

    public set options(value: TOption[]) {
        this.setProperty('options', value);
    }

  protected trackDisabledChoices(options: () => unknown = () => this.options): void {
    trackRetiredChoices(this.formControl, options);
  }

  public override setProperty(name: string, value: unknown): void {
    super.setProperty(name, value);
    if (name === 'options') this.formControl?.updateValueAndValidity();
  }

  public get tooltip(): string {
    return this.getStringProperty('tooltip');
  }

    public set tooltip(value: string) {
        this.setProperty('tooltip', value);
    }

    public get placeholder(): string {
        return this.getStringProperty('placeholder');
    }

    public set placeholder(value: string) {
        this.setProperty('placeholder', value);
    }

    protected getOptionInputConfig(expectedComponentName: string): TConfig | undefined {
        const formComponentFrame = this.componentDefinition;
        if (!isTypeFieldDefinitionName<TFieldComponent>(formComponentFrame, expectedComponentName)) {
            throw new Error(`${this.logName}: Expected ${expectedComponentName} but got ${JSON.stringify(formComponentFrame)}`);
        }
        return formComponentFrame.config;
    }

    protected setControlValue(value: TValue): void {
        if (!this.formControl || this.isDisabled || this.isReadonly) {
            return;
        }
        this.formControl.setValue(value);
        this.formControl.markAsDirty();
        this.formControl.markAsTouched();
    }

    public isOptionDisabled(option: TOption): boolean {
        const enabled: unknown = _get(this.componentDefinition?.config, 'enabledOptionValues');
        const notEnabled = Array.isArray(enabled) && !enabled.includes(option.value);
        return this.isDisabled || this.isReadonly || option.disabled === true || notEnabled;
    }

    public getOptionId(opt: TOption): string {
        return `${this.name}-${opt.value}`;
    }

    public getOptionName(index: number): string {
        return this.name ?? index?.toString();
    }
}

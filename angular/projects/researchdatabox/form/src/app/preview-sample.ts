import { AbstractControl, FormArray, FormGroup } from '@angular/forms';

/** Overlay rendered controls on the sample. Associate repeatable rows with
 * their controls so hidden answers follow the row when it moves or is removed.
 */
export class PreviewSample {
  private readonly originalRows = new WeakMap<AbstractControl, unknown>();
  private readonly initializedArrays = new WeakSet<FormArray>();

  constructor(private readonly initial: Record<string, unknown>) {}

  read(form: FormGroup, include: (name: string) => boolean): Record<string, unknown> {
    const edits = Object.entries(form.controls)
      .filter(([name]) => include(name))
      .map(([name, control]) => [
        name,
        this.readControl(control, Object.hasOwn(this.initial, name) ? this.initial[name] : undefined),
      ]);
    return { ...this.initial, ...Object.fromEntries(edits) };
  }

  private readControl(control: AbstractControl, original: unknown): unknown {
    if (control instanceof FormArray) {
      if (!this.initializedArrays.has(control)) {
        this.initializedArrays.add(control);
        if (Array.isArray(original)) {
          control.controls.forEach((row, index) => this.originalRows.set(row, original[index]));
        }
      }
      return control.controls.map(row => this.readControl(row, this.originalRows.get(row)));
    }
    if (control instanceof FormGroup) {
      const base = original && typeof original === 'object' && !Array.isArray(original) ? original : {};
      const edited = Object.entries(control.controls).map(([name, child]) => [
        name,
        this.readControl(child, Object.hasOwn(base, name) ? Reflect.get(base, name) : undefined),
      ]);
      return { ...base, ...Object.fromEntries(edited) };
    }
    return control.getRawValue() ?? null;
  }
}

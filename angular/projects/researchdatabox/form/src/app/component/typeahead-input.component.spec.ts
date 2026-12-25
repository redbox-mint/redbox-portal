import { syncComponentDisplayFromModel } from '../form-state/custom-display-sync.control';
import { TestBed } from "@angular/core/testing";
import { TypeaheadModule } from "ngx-bootstrap/typeahead";
import { By } from "@angular/platform-browser";
import { RecordActionResult } from "@researchdatabox/portal-ng-common";
import { firstValueFrom } from "rxjs";
import {
  FormConfigFrame,
  TypeaheadInputDefaultNoResultsMessageKey,
  TypeaheadInputModelOptionValue,
  TypeaheadOption,
  jsonataCompileAndEvaluate
} from "@researchdatabox/sails-ng-common";
import {createFormAndWaitForReady, createTestbedModule, DynamicAssetOptions} from "../helpers.spec";
import { FormComponentEventBus, createFieldValueChangedEvent } from "../form-state";
import { TypeaheadDataService } from "../service/typeahead-data.service";
import { TypeaheadInputComponent } from "./typeahead-input.component";
import type { TypeaheadMatch } from "ngx-bootstrap/typeahead";
import i18next from "i18next";
import {RepeatableComponent, RepeatableElementLayoutComponent} from "./repeatable.component";
import {SimpleInputComponent} from "./simple-input.component";
import {ContentComponent} from "./content.component";
import {GroupFieldComponent} from "./group.component";

describe("TypeaheadInputComponent", () => {
  let translationService: any;

  async function registerTranslations(items: Record<string, string>): Promise<void> {
    if (!i18next.isInitialized) {
      await i18next.init({
        lng: 'en',
        fallbackLng: 'en',
        returnEmptyString: false,
        resources: { en: { translation: {} } },
      });
    }
    i18next.addResourceBundle('en', 'translation', items, true, true);
    await i18next.changeLanguage('en');
    Object.assign(translationService.translationMap, items);
  }

    beforeEach(async () => {
      ({ translationService } = await createTestbedModule({
            declarations: {
                "TypeaheadInputComponent": TypeaheadInputComponent,
                "SimpleInputComponent": SimpleInputComponent,
                "ContentComponent": ContentComponent,
                "RepeatableComponent": RepeatableComponent,
                "RepeatableElementLayoutComponent": RepeatableElementLayoutComponent,
                "GroupFieldComponent": GroupFieldComponent,
            },
            imports: {
                "TypeaheadModule": TypeaheadModule
            }
        }));
      translationService.getCurrentLanguage = jasmine.createSpy('getCurrentLanguage').and.returnValue('en');
      translationService.translationMap = translationService.translationMap || {};
      translationService.t = jasmine.createSpy('t').and.callFake((key: string) => translationService.translationMap[key] ?? key);
    });

    it("should create component", () => {
        const fixture = TestBed.createComponent(TypeaheadInputComponent);
        const component = fixture.componentInstance;
        expect(component).toBeDefined();
    });

    it("shows validation after an unchanged loaded scalar loses focus without rewriting it", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [{
                name: "reference",
                component: {
                    class: "TypeaheadInputComponent",
                    config: {
                        sourceType: "static",
                        valueMode: "value",
                        requireSelection: false,
                        minChars: 100,
                        staticOptions: [{ label: "123", value: "123" }]
                    }
                },
                model: {
                    class: "TypeaheadInputModel",
                    config: {
                        value: "invalid-reference",
                        validators: [{
                            class: "pattern",
                            message: "Use digits only",
                            config: { pattern: "^[0-9]+$", description: "digits only" }
                        }]
                    }
                }
            }]
        };
        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        const writeValue = spyOn(component.model!, "setValue").and.callThrough();

        expect(component.formControl.invalid).toBeTrue();
        expect(component.formControl.untouched).toBeTrue();
        expect(component.showValidationErrors).toBeFalse();
        expect(input.classList.contains("is-invalid")).toBeFalse();

        input.dispatchEvent(new Event("focus"));
        input.dispatchEvent(new Event("blur"));
        await fixture.whenStable();
        fixture.detectChanges();

        expect(component.displayControl.touched).toBeTrue();
        expect(component.formControl.touched).toBeTrue();
        expect(component.formControl.pristine).toBeTrue();
        expect(component.showValidationErrors).toBeTrue();
        expect(input.classList.contains("is-invalid")).toBeTrue();
        expect(component.model!.getValue()).toBe("invalid-reference");
        expect(writeValue).not.toHaveBeenCalled();
    });

    for (const configuredFields of [false, true]) {
        for (const origin of ["selected", "loaded"]) {
            it(`preserves an unchanged ${origin} ${configuredFields ? "configured" : "default"} option object on blur`, async () => {
                const storedValue: TypeaheadInputModelOptionValue = configuredFields
                    ? { dc_title: "Synthetic funder", dc_identifier: "synthetic-funder-123", extra: "retained" }
                    : { label: "Synthetic funder", value: "synthetic-funder-123", sourceType: "static", extra: "retained" };
                const option: TypeaheadOption = {
                    label: "Synthetic funder",
                    value: "synthetic-funder-123",
                    sourceType: "static",
                    raw: storedValue
                };
                const formConfig: FormConfigFrame = {
                    name: "testing",
                    componentDefinitions: [{
                        name: "funder",
                        component: {
                            class: "TypeaheadInputComponent",
                            config: {
                                sourceType: "static",
                                valueMode: "optionObject",
                                requireSelection: false,
                                minChars: 100,
                                staticOptions: [option],
                                ...(configuredFields ? {
                                    labelField: "dc_title",
                                    valueField: "dc_identifier",
                                    optionObjectFields: { dc_title: "dc_title", dc_identifier: "dc_identifier" }
                                } : {})
                            }
                        },
                        model: { class: "TypeaheadInputModel", config: { value: origin === "loaded" ? storedValue : null } }
                    }]
                };
                const { fixture } = await createFormAndWaitForReady(formConfig);
                const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
                const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
                if (origin === "selected") {
                    component.onSelect({ item: option } as TypeaheadMatch);
                }
                const confirmedValue = component.model!.getValue();
                expect(component.allowFreeText).toBeTrue();
                expect(input.value).toBe("Synthetic funder");
                if (origin === "loaded") expect(component.formControl.untouched).toBeTrue();

                input.dispatchEvent(new Event("focus"));
                input.dispatchEvent(new Event("blur"));
                input.dispatchEvent(new Event("blur"));
                await fixture.whenStable();

                expect(component.model!.getValue()).toBe(confirmedValue);
                expect(component.formControl.touched).toBeTrue();
                expect(component.model!.getValue()).toEqual(origin === "loaded" ? storedValue : configuredFields
                    ? { dc_title: "Synthetic funder", dc_identifier: "synthetic-funder-123" }
                    : { label: "Synthetic funder", value: "synthetic-funder-123", sourceType: "static" });

                // A real edit must discard the old identifier, including an edit
                // back to the original label after another free-text commit.
                for (const text of ["Edited funder", "Synthetic funder"]) {
                    input.value = text;
                    input.dispatchEvent(new Event("input"));
                    input.dispatchEvent(new Event("blur"));
                    await fixture.whenStable();
                    expect(component.model!.getValue()).toEqual(configuredFields
                        ? { dc_title: text }
                        : { label: text, value: text, sourceType: "freeText" });
                    const freeTextValue = component.model!.getValue();
                    input.dispatchEvent(new Event("blur"));
                    expect(component.model!.getValue()).toBe(freeTextValue);
                }

                input.value = "";
                input.dispatchEvent(new Event("input"));
                input.dispatchEvent(new Event("blur"));
                await fixture.whenStable();
                expect(component.model!.getValue()).toBeNull();
            });
        }
    }

    it("renders and stores free text as a string alongside projected selections", async () => {
        const config: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [{
                name: "lookup",
                component: {
                    class: "TypeaheadInputComponent",
                    config: {
                        sourceType: "static",
                        valueMode: "optionObject",
                        freeTextValueMode: "string",
                        optionObjectFields: { id: "value" }
                    }
                },
                model: { class: "TypeaheadInputModel", config: { value: "Historical text" } }
            }]
        };
        const { fixture } = await createFormAndWaitForReady(config);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        expect(input.value).toBe("Historical text");
        input.value = "New free text";
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("blur"));
        expect(component.model!.getValue()).toBe("New free text");
        component.onSelect({ item: { label: "Selected", value: "selected" } } as TypeaheadMatch);
        expect(component.model!.getValue()).toEqual({ id: "selected" });
    });

    it("displays and keeps declared historical fields on an incoming option object", async () => {
        const value = { label: "Legacy label", grant_number: ["G-1", "G-2"], known_ids: null };
        const config: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [{
                name: "grant",
                component: {
                    class: "TypeaheadInputComponent",
                    config: {
                        valueMode: "optionObject",
                        freeTextValueMode: "string",
                        optionObjectFields: { title: "label" },
                        optionObjectPropertyTypes: {
                            label: ["string"],
                            grant_number: ["string", "null", { items: ["string"] }],
                            known_ids: ["string", "null"]
                        }
                    }
                },
                model: { class: "TypeaheadInputModel" }
            }]
        };
        const { fixture } = await createFormAndWaitForReady(config);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.model!.setValue(value);
        fixture.detectChanges();
        expect(component.displayControl.value).toBe(value.label);
        component.onBlur();
        expect(component.model!.getValue()).toEqual(value);

        component.onSelect({
            item: { label: "Selected", value: "G-3", raw: { label: "Selected", grant_number: "G-3" } }
        } as TypeaheadMatch);
        expect(component.model!.getValue()).toEqual({ title: "Selected" });
    });

    it("keeps Mint grants when the user leaves an unchanged display and still supports clearing", async () => {
        const { fixture } = await createFormAndWaitForReady({
            name: "testing",
            componentDefinitions: [{
                name: "grant",
                component: {
                    class: "TypeaheadInputComponent",
                    config: {
                        sourceType: "namedQuery",
                        queryId: "activity_title",
                        labelField: "title",
                        valueField: "dc_title",
                        valueMode: "optionObject",
                        freeTextValueMode: "string",
                        optionObjectFields: { title: "title", dc_title: "dc_title" },
                        optionObjectPropertyTypes: {
                            label: ["string", "null", { items: ["string"] }],
                            grant_number: ["string", "null", { items: ["string"] }]
                        }
                    }
                },
                model: { class: "TypeaheadInputModel" }
            }]
        });
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        const mint = { label: [], grant_number: ["G-123"] } as unknown as TypeaheadInputModelOptionValue;
        for (const { grant, display } of [
            { grant: { ...mint, dc_title: "Mint grant" }, display: "Mint grant" },
            { grant: { ...mint, title: "Activity title" }, display: "Activity title" },
            { grant: mint, display: "" }
        ]) {
            component.model!.setValue(grant);
            fixture.detectChanges();
            component.formControl.markAsPristine();
            expect(input.value).toBe(display);
            input.dispatchEvent(new Event("focus"));
            input.dispatchEvent(new Event("blur"));
            expect(component.model!.getValue()).toEqual(grant);
            expect(component.formControl.pristine).toBeTrue();
        }

        component.model!.setValue({ ...mint, dc_title: "Mint grant" });
        fixture.detectChanges();
        input.value = "";
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("blur"));
        expect(component.model!.getValue()).toBeNull();
        expect(component.formControl.dirty).toBeTrue();
    });

    it("submits historical grants copied from a Data Record into an empty Publication form", async () => {
        const grantField = "foaf:fundedBy_vivo:Grant";
        const template = 'event.value.`foaf:fundedBy_vivo:Grant`';
        const config: FormConfigFrame = {
            name: "publication",
            componentDefinitions: [{
                name: grantField,
                expressions: [{
                    name: "copy-grants",
                    config: {
                        conditionKind: "jsonpointer",
                        condition: "/dataRecordGetter::field.value.changed",
                        runOnFormReady: false,
                        target: "model.value",
                        hasTemplate: true,
                        template,
                    }
                }],
                component: {
                    class: "RepeatableComponent",
                    config: {
                        allowZeroRows: false,
                        elementTemplate: {
                            name: "",
                            component: {
                                class: "TypeaheadInputComponent",
                                config: {
                                    sourceType: "namedQuery",
                                    queryId: "grants",
                                    labelField: "title",
                                    valueField: "dc_title",
                                    requireSelection: false,
                                    valueMode: "optionObject",
                                    optionObjectFields: { title: "title", dc_title: "dc_title" },
                                    optionObjectPropertyTypes: {
                                        label: ["string", "null"],
                                        grant_number: ["string", "null", { items: ["string"] }]
                                    },
                                    freeTextValueMode: "string"
                                }
                            },
                            model: { class: "TypeaheadInputModel" },
                            layout: { class: "RepeatableElementLayout" }
                        }
                    }
                },
                model: { class: "RepeatableModel", config: { value: [] } }
            }]
        };
        const grants = [
            { title: "Stored title", label: "Legacy label" },
            { dc_title: "Synthetic Mint grant", grant_number: ["G-1", "G-2"], label: null }
        ];
        const { fixture, formComponent } = await createFormAndWaitForReady(config, {
            oid: "publication", recordType: "dataPublication", editMode: true
        }, undefined, {
            entries: [{
                urlKeyStart: "http://localhost/default/rdmp/dynamicAsset/formCompiledItems/",
                callable: (_key, _path, context) => jsonataCompileAndEvaluate(template, context)
            }]
        });
        const update = spyOn(formComponent.recordService, "update").and.resolveTo(RecordActionResult.fromResponse({
            success: true, oid: "publication", message: "", data: null,
        }));
        const eventBus = TestBed.inject(FormComponentEventBus);
        fixture.ngZone!.run(() => eventBus.publish(createFieldValueChangedEvent({
            fieldId: "/dataRecordGetter",
            sourceId: "/dataRecordGetter",
            formScopeId: formComponent.eventScopeId,
            value: { oid: "data-record", [grantField]: grants },
        })));
        await fixture.whenStable();

        await formComponent.saveForm({ force: true });
        expect(update).toHaveBeenCalledTimes(1);
        expect(update.calls.mostRecent().args[1]).toEqual({ [grantField]: grants });
    });

    it("renders pre-populated optionObject label", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            valueMode: "optionObject",
                            staticOptions: [
                                { label: "Jane Doe", value: "jane" },
                                { label: "John Smith", value: "john" }
                            ]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {
                            value: { label: "Jane Doe", value: "jane" }
                        }
                    }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        expect(input.value).toBe("Jane Doe");
    });

    it("stores configured optionObject fields from the selected raw result", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "research_master_project_id",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "namedQuery",
                            queryId: "activity",
                            labelField: "dc_title",
                            valueField: "grant_number",
                            valueMode: "optionObject",
                            optionObjectFields: {
                                dc_title: "dc_title",
                                grant_number: "grant_number"
                            },
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;

        // Mirrors CQU Research Master grants: persist the configured fields, not label/value.
        component.onSelect({
            item: {
                label: "Improving the transition of agricultural students between vocational and higher education - RSH/4414",
                value: "0980024219",
                sourceType: "namedQuery",
                raw: {
                    dc_title: "Improving the transition of agricultural students between vocational and higher education - RSH/4414",
                    grant_number: "0980024219"
                }
            }
        } as TypeaheadMatch);

        expect((formComponent as any).form.get("research_master_project_id")?.value).toEqual({
            dc_title: "Improving the transition of agricultural students between vocational and higher education - RSH/4414",
            grant_number: "0980024219"
        });
        expect((fixture.nativeElement.querySelector("input") as HTMLInputElement).value).toBe(
            "Improving the transition of agricultural students between vocational and higher education - RSH/4414"
        );
    });

    it("prevents free text for configured optionObject fields without a label or value mapping", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "external_id",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            valueMode: "optionObject",
                            requireSelection: false,
                            labelField: "name",
                            valueField: "code",
                            optionObjectFields: {
                                identifier: "id"
                            },
                            staticOptions: [
                                {
                                    label: "Known item",
                                    value: "known",
                                    raw: { id: "known-id", name: "Known item", code: "known" }
                                }
                            ],
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;

        expect(component.allowFreeText).toBeFalse();

        input.value = "Custom Entry";
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("blur"));
        await fixture.whenStable();

        expect((formComponent as any).form.get("external_id")?.value).toBeNull();
    });

    it("stores configured free text only in label-equivalent fields", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "research_master_project_id",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            valueMode: "optionObject",
                            requireSelection: false,
                            labelField: "dc_title",
                            valueField: "grant_number",
                            optionObjectFields: {
                                dc_title: "dc_title",
                                grant_number: "grant_number"
                            },
                            staticOptions: [
                                {
                                    label: "Known project",
                                    value: "RSH/4414",
                                    raw: { dc_title: "Known project", grant_number: "RSH/4414" }
                                }
                            ]
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;

        input.value = "Custom project";
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("blur"));
        await fixture.whenStable();

        expect((formComponent as any).form.get("research_master_project_id")?.value).toEqual({
            dc_title: "Custom project"
        });
    });

    it("renders a pre-populated configured optionObject label", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "research_master_project_id",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "namedQuery",
                            queryId: "activity",
                            labelField: "dc_title",
                            valueField: "grant_number",
                            valueMode: "optionObject",
                            optionObjectFields: {
                                dc_title: "dc_title",
                                grant_number: "grant_number"
                            },
                            minChars: 1
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {
                            value: {
                                dc_title: "Improving nursing workforce retention in rural Central Queensland",
                                grant_number: "14875"
                            }
                        }
                    }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        // Existing records with custom object fields must still render a readable label.
        expect(input.value).toBe("Improving nursing workforce retention in rural Central Queensland");
    });

    it("restores stored option fields when their source paths have changed", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [{
                name: "project_lookup",
                component: {
                    class: "TypeaheadInputComponent",
                    config: {
                        sourceType: "namedQuery",
                        queryId: "projects",
                        labelField: "title",
                        valueField: "identifier",
                        valueMode: "optionObject",
                        optionObjectFields: {title: "metadata.displayTitle", identifier: "metadata.recordId"}
                    }
                },
                model: {
                    class: "TypeaheadInputModel",
                    config: {value: {title: "Legacy project", identifier: "R-42"}}
                }
            }]
        };

        const {fixture, formComponent} = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;

        expect((fixture.nativeElement.querySelector("input") as HTMLInputElement).value).toBe("Legacy project");
        expect((component as any).getOptionObjectValue(formComponent.form?.controls["project_lookup"].value)).toBe("R-42");
        expect(formComponent.form?.controls["project_lookup"].value).toEqual({title: "Legacy project", identifier: "R-42"});
    });

    it("updates displayed text when the underlying model value changes after init", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "namedQuery",
                            queryId: "party",
                            minChars: 1,
                            requireSelection: true
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {}
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;

        (formComponent as any).form.get("person_lookup")?.setValue("Andrew");
        await fixture.whenStable();
        fixture.detectChanges();

        expect(input.value).toBe("Andrew");
    });

    it("updates displayed text when the underlying model value changes silently after init", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [
                                { label: "Alice Scott", value: "Alice Scott" },
                                { label: "Jane Doe", value: "Jane Doe" }
                            ]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {}
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;

        (formComponent as any).form.get("person_lookup")?.setValue("Alice Scott", { emitEvent: false });
        await syncComponentDisplayFromModel(formComponent.getComponentDefByName('person_lookup')?.component);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(input.value).toBe("Alice Scott");
    });

    it("replaces an existing option-object display after a silent system update", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [{ label: "Local Admin", value: "Local Admin" }],
                            valueMode: "optionObject",
                            labelField: "text_full_name",
                            valueField: "text_full_name",
                            optionObjectFields: { text_full_name: "text_full_name" }
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: { value: { text_full_name: "Local Admin" } }
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        expect(input.value).toBe("Local Admin");

        (formComponent as any).form.get("person_lookup")?.setValue(
            { text_full_name: "Hannah O'Rourke" },
            { emitEvent: false }
        );
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(input.value).toBe("Hannah O'Rourke");
    });

    it("stores free text as optionObject by default", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            valueMode: "optionObject",
                            staticOptions: [{ label: "Alpha", value: "alpha" }]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {}
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        input.value = "Custom Person";
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("blur"));
        await fixture.whenStable();

        const value = (formComponent as any).form.value?.person_lookup;
        expect(value).toEqual({
            label: "Custom Person",
            value: "Custom Person",
            sourceType: "freeText"
        });
        expect((formComponent as any).form.get("person_lookup")?.dirty).toBeTrue();
    });

    it("does not store free text when selection is required", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            requireSelection: true,
                            staticOptions: [{ label: "Alpha", value: "alpha" }]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {}
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        input.value = "Custom Person";
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("blur"));
        await fixture.whenStable();

        expect((formComponent as any).form.value?.person_lookup).toBeNull();
        // Free text must not linger in the display when selection is required.
        expect(component.displayControl.value).toBe("");
    });

    it("restores the last selected option when free text is entered and selection is required", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            valueMode: "optionObject",
                            requireSelection: true,
                            staticOptions: [{ label: "Jane Doe", value: "jane" }]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {}
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;

        // Confirm a valid lookup selection first.
        component.onSelect({
            item: { label: "Jane Doe", value: "jane", sourceType: "static" }
        } as TypeaheadMatch);
        expect(component.displayControl.value).toBe("Jane Doe");

        // Then overwrite it with free text and blur.
        component.displayControl.setValue("Custom Person");
        component.onBlur();

        // The free text is discarded and the confirmed selection is restored.
        expect(component.displayControl.value).toBe("Jane Doe");
        expect((formComponent as any).form.get("person_lookup")?.value).toEqual({
            label: "Jane Doe",
            value: "jane",
            sourceType: "static"
        });
    });

    it("restores a pre-populated value when free text is entered and selection is required", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            requireSelection: true,
                            staticOptions: [{ label: "Jane Doe", value: "Jane Doe" }]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: { value: "Jane Doe" }
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        expect(component.displayControl.value).toBe("Jane Doe");

        // Overwrite the pre-populated value with free text and blur.
        component.displayControl.setValue("Custom Person");
        component.onBlur();

        expect(component.displayControl.value).toBe("Jane Doe");
        expect((formComponent as any).form.get("person_lookup")?.value).toBe("Jane Doe");
    });

    it("marks the control dirty when a suggestion is selected", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                          // valueMode is 'value' by default
                            staticOptions: [{ label: "Jane Doe", value: "jane" }]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {}
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;

        component.onSelect({
            item: {
                label: "Jane Doe",
                value: "jane",
                sourceType: "static"
            }
        } as TypeaheadMatch);

        expect((formComponent as any).form.get("person_lookup")?.value).toBe("jane");
        expect((formComponent as any).form.get("person_lookup")?.dirty).toBeTrue();
    });

    it("dismisses the no matches status when the input loses focus", async () => {
        await registerTranslations({
            [TypeaheadInputDefaultNoResultsMessageKey]: "No matches found"
        });
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [{ label: "Jane Doe", value: "jane" }],
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        component.displayControl.setValue("unknown");
        await firstValueFrom(component.suggestions$);
        fixture.detectChanges();

        expect(component.searchState).toBe("no-results");
        expect(String((fixture.nativeElement as HTMLElement).textContent ?? "")).toContain("No matches found");

        input.dispatchEvent(new Event("blur"));
        fixture.detectChanges();

        expect(component.searchState).toBe("idle");
        expect(String((fixture.nativeElement as HTMLElement).textContent ?? "")).not.toContain("No matches found");
    });

    it("renders the configured no results translation key", async () => {
        await registerTranslations({
            "@custom-typeahead-no-results": "No people matched this search"
        });
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [{ label: "Jane Doe", value: "jane" }],
                            minChars: 1,
                            noResultsMessageKey: "@custom-typeahead-no-results"
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("unknown");
        await firstValueFrom(component.suggestions$);
        fixture.detectChanges();

        expect(component.noResultsMessageKey).toBe("@custom-typeahead-no-results");
        expect(String((fixture.nativeElement as HTMLElement).textContent ?? ""))
            .toContain("No people matched this search");
    });

    it("does not restore the no matches status when a lookup completes after blur", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        let resolveSearch: (options: TypeaheadOption[]) => void = () => undefined;
        spyOn(typeaheadDataService, "searchStatic").and.returnValue(new Promise<TypeaheadOption[]>(resolve => {
            resolveSearch = resolve;
        }));
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [{ label: "Jane Doe", value: "jane" }],
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        component.displayControl.setValue("unknown");
        const lookup = firstValueFrom(component.suggestions$);
        expect(component.searchState).toBe("loading");

        input.dispatchEvent(new Event("blur"));
        resolveSearch([]);
        await lookup;
        fixture.detectChanges();

        expect(component.searchState).toBe("idle");
        expect(String((fixture.nativeElement as HTMLElement).textContent ?? "")).not.toContain("No matches found");
    });

    it("does not apply an earlier valid lookup after another valid query is entered", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        let resolveFirstSearch: (options: TypeaheadOption[]) => void = () => undefined;
        let resolveReplacementSearch: (options: TypeaheadOption[]) => void = () => undefined;
        const searchStatic = spyOn(typeaheadDataService, "searchStatic").and.callFake((search: string) =>
            new Promise<TypeaheadOption[]>(resolve => {
                if (search === "first") {
                    resolveFirstSearch = resolve;
                    return;
                }
                resolveReplacementSearch = resolve;
            })
        );
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [{ label: "Jane Doe", value: "jane" }],
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("first");
        const firstLookup = firstValueFrom(component.suggestions$);
        expect(searchStatic).toHaveBeenCalledTimes(1);

        component.displayControl.setValue("second");
        expect(searchStatic).toHaveBeenCalledTimes(1);
        resolveFirstSearch([]);
        await firstLookup;

        expect(component.searchState).not.toBe("no-results");

        const replacementLookup = firstValueFrom(component.suggestions$);
        expect(searchStatic).toHaveBeenCalledTimes(2);
        expect(searchStatic.calls.mostRecent().args[0]).toBe("second");
        resolveReplacementSearch([{ label: "Second result", value: "second" }]);
        await replacementLookup;

        expect(component.searchState).toBe("idle");
    });

    it("keeps the display control in sync with disabled state changes", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "person_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [{ label: "Jane Doe", value: "jane" }]
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {}
                    }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;

        expect(component.displayControl.disabled).toBeFalse();
        expect(input.disabled).toBeFalse();

        component.setDisabled(true, { emitEvent: false, onlySelf: true });
        await fixture.whenStable();
        fixture.detectChanges();

        expect(component.isDisabled).toBeTrue();
        expect(component.displayControl.disabled).toBeTrue();
        expect(input.disabled).toBeTrue();
        expect((formComponent as any).form.get("person_lookup")?.disabled).toBeTrue();

        component.setDisabled(false, { emitEvent: false, onlySelf: true });
        await fixture.whenStable();
        fixture.detectChanges();

        expect(component.isDisabled).toBeFalse();
        expect(component.displayControl.disabled).toBeFalse();
        expect(input.disabled).toBeFalse();
        expect((formComponent as any).form.get("person_lookup")?.disabled).toBeFalse();
    });

    it("honours a field.disabled gate expression applied on form ready", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "dataRecord",
                    component: { class: "SimpleInputComponent", config: { type: "text" } },
                    model: { class: "SimpleInputModel", config: { value: "" } }
                },
                {
                    name: "person_lookup",
                    expressions: [
                        {
                            name: "gate-on-data-record",
                            config: {
                                conditionKind: "jsonpointer",
                                condition: "/dataRecord::field.value.changed",
                                target: "field.disabled",
                                hasTemplate: true,
                                template: "event.value ? false : true",
                                runOnFormReady: true
                            }
                        }
                    ],
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "static",
                            staticOptions: [{ label: "Jane Doe", value: "jane" }]
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                },
                {
                    name: "gated_text",
                    expressions: [
                        {
                            name: "gate-on-data-record",
                            config: {
                                conditionKind: "jsonpointer",
                                condition: "/dataRecord::field.value.changed",
                                target: "field.disabled",
                                hasTemplate: true,
                                template: "event.value ? false : true",
                                runOnFormReady: true
                            }
                        }
                    ],
                    component: { class: "SimpleInputComponent", config: { type: "text" } },
                    model: { class: "SimpleInputModel", config: { value: "" } }
                }
            ]
        };

        // 'event.value ? false : true' compiled server-side, mocked here.
        const dynamicAssetOptions: DynamicAssetOptions = {
            entries: [{
                urlKeyStart: "http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp",
                callable: function (keyStr: string, key: (string | number)[], context: any) {
                    return context?.event?.value ? false : true;
                }
            }]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, undefined, undefined, dynamicAssetOptions);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelectorAll("input")[1] as HTMLInputElement;
        const simpleInputs = fixture.debugElement.queryAll(By.directive(SimpleInputComponent));
        const gated = simpleInputs[simpleInputs.length - 1].componentInstance as SimpleInputComponent;

        // Selecting a data record lifts the gate, clearing it re-applies it.
        (formComponent as any).form.controls.dataRecord.setValue("record-1");
        await fixture.whenStable();
        fixture.detectChanges();
        expect((gated as any).isDisabled).toBeFalse();
        expect(component.isDisabled).toBeFalse();
        expect(component.displayControl.disabled).toBeFalse();

        (formComponent as any).form.controls.dataRecord.setValue("");
        await fixture.whenStable();
        fixture.detectChanges();
        // The typeahead must gate in step with the plain input control field.
        expect((gated as any).isDisabled).toBeTrue();
        expect(component.isDisabled).toBeTrue();
        expect(component.displayControl.disabled).toBeTrue();
        expect(input.disabled).toBeTrue();
    });

    it("keeps an empty repeatable pristine when its disabled gate opens", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "geolocations",
                    component: {
                        class: "RepeatableComponent",
                        config: {
                            disabled: true,
                            elementTemplate: {
                                name: "",
                                component: {
                                    class: "TypeaheadInputComponent",
                                    config: { sourceType: "static", staticOptions: [] }
                                },
                                model: { class: "TypeaheadInputModel", config: {} },
                                layout: { class: "RepeatableElementLayout", config: {} }
                            }
                        }
                    },
                    model: { class: "RepeatableModel", config: { value: [null] } },
                    layout: { class: "DefaultLayout", config: { disabled: true } }
                }
            ]
        };
        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component: TypeaheadInputComponent = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance;
        const input: HTMLInputElement = fixture.nativeElement.querySelector("redbox-typeahead-input input");

        expect(input.disabled).toBeTrue();
        expect(formComponent.form?.pristine).toBeTrue();

        const repeatable: RepeatableComponent = fixture.debugElement.query(By.directive(RepeatableComponent)).componentInstance;
        repeatable.setDisabled(false);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(input.disabled).toBeFalse();
        expect(component.formControl.value).toBeNull();
        expect(component.formControl.pristine).toBeTrue();
        expect(component.formControl.untouched).toBeTrue();
        expect(formComponent.form?.pristine).toBeTrue();

        // Opening the gate must still leave real edits able to update the model.
        input.value = "Newcastle";
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("blur"));
        await fixture.whenStable();
        expect(component.formControl.value).toBe("Newcastle");
        expect(formComponent.form?.dirty).toBeTrue();
    });

    it("honours a field.disabled gate expression when nested inside a repeatable", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "dataRecord",
                    component: { class: "SimpleInputComponent", config: { type: "text" } },
                    model: { class: "SimpleInputModel", config: { value: "" } }
                },
                {
                    name: "grants",
                    component: {
                        class: "RepeatableComponent",
                        config: {
                            elementTemplate: {
                                name: "",
                                component: {
                                    class: "GroupComponent",
                                    config: {
                                        componentDefinitions: [
                                            {
                                                name: "grant_lookup",
                                                expressions: [
                                                    {
                                                        name: "gate-on-data-record",
                                                        config: {
                                                            conditionKind: "jsonpointer",
                                                            condition: "/dataRecord::field.value.changed",
                                                            target: "field.disabled",
                                                            hasTemplate: true,
                                                            template: "event.value ? false : true",
                                                            runOnFormReady: true
                                                        }
                                                    }
                                                ],
                                                component: {
                                                    class: "TypeaheadInputComponent",
                                                    config: {
                                                        sourceType: "static",
                                                        staticOptions: [{ label: "Jane Doe", value: "jane" }]
                                                    }
                                                },
                                                model: { class: "TypeaheadInputModel" },
                                                layout: { class: "InlineLayout", config: {} }
                                            }
                                        ]
                                    }
                                },
                                model: { class: "GroupModel" },
                                layout: { class: "RepeatableElementLayout" }
                            }
                        }
                    },
                    layout: { class: "DefaultLayout", config: {} },
                    model: { class: "RepeatableModel", config: { value: [{ grant_lookup: null }] } }
                }
            ]
        };

        const dynamicAssetOptions: DynamicAssetOptions = {
            entries: [{
                urlKeyStart: "http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp",
                callable: function (keyStr: string, key: (string | number)[], context: any) {
                    // 'event.value ? false : true'
                    return context?.event?.value ? false : true;
                }
            }]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig, undefined, undefined, dynamicAssetOptions);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;

        (formComponent as any).form.controls.dataRecord.setValue("record-1");
        await fixture.whenStable();
        fixture.detectChanges();

        (formComponent as any).form.controls.dataRecord.setValue("");
        await fixture.whenStable();
        fixture.detectChanges();

        expect(component.isDisabled).toBeTrue();
        expect(component.displayControl.disabled).toBeTrue();

        // A row added while the gate is applied must also come up disabled.
        const repeatable = fixture.debugElement.query(By.directive(RepeatableComponent)).componentInstance as RepeatableComponent;
        await (repeatable as any).appendNewElement();
        await fixture.whenStable();
        fixture.detectChanges();
        const allTypeaheads = fixture.debugElement.queryAll(By.directive(TypeaheadInputComponent));
        const added = allTypeaheads[allTypeaheads.length - 1].componentInstance as TypeaheadInputComponent;
        expect(added.isDisabled).toBeTrue();
        expect(added.displayControl.disabled).toBeTrue();
        const addedInput = fixture.nativeElement.querySelectorAll("input")[allTypeaheads.length] as HTMLInputElement;
        expect(addedInput?.disabled).toBeTrue();

        expect(component.isDisabled).toBeTrue();
        expect(component.displayControl.disabled).toBeTrue();
    });

    it("shows misconfiguration message when named query source lacks queryId", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "broken_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "namedQuery"
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const text = String((fixture.nativeElement as HTMLElement).textContent ?? "");
        expect(text).toContain("@form-typeahead-missing-query-id");
    });

    it("shows misconfiguration message when external source lacks provider", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "broken_external_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "external"
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const text = String((fixture.nativeElement as HTMLElement).textContent ?? "");
        expect(text).toContain("@form-typeahead-missing-provider");
    });

    it("shows misconfiguration message when service source lacks serviceId", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "broken_service_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "service"
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const text = String((fixture.nativeElement as HTMLElement).textContent ?? "");
        expect(text).toContain("@form-typeahead-missing-service-id");
    });

    it("renders named query suggestions with labelTemplate from query response fields", async () => {
      const dynamicAssetOptions: DynamicAssetOptions = {
        entries: [{
          urlKeyStart: "http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp/oid-generated-",
          callable: function (keyStr: string, key: (string | number)[], context: any, extra?: any) {
            switch (keyStr) {
              case "componentDefinitions__0__component__config__labelTemplate":
                return `${context?.raw?.title ?? ""} (${context?.raw?.code ?? ""})`;
              default:
                throw new Error(`Unknown key: ${keyStr}`);
            }
          }
        }]
      };
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        spyOn(typeaheadDataService, "searchNamedQueryLookup").and.resolveTo({ options: [
            {
                label: "Default Label",
                value: "abc-001",
                sourceType: "namedQuery",
                raw: {
                    code: "ABC-001",
                    title: "Project Atlas"
                }
            }
        ] });

        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "query_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "namedQuery",
                            queryId: "projectLookup",
                            labelTemplate: "{{raw.title}} ({{raw.code}})",
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(
          formConfig, undefined, undefined, dynamicAssetOptions);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("atlas");
        const options = await firstValueFrom(component.suggestions$);
        expect(options[0]?.label).toBe("Project Atlas (ABC-001)");
    });

    it("displays the scalar value after selection while keeping the full suggestion and raw row", async () => {
        const option: TypeaheadOption = {
            label: "Tom O'Connor — School of Engineering",
            value: "Tom O'Connor",
            sourceType: "namedQuery",
            raw: { email: "tom@example.edu" }
        };
        spyOn(TestBed.inject(TypeaheadDataService), "searchNamedQueryLookup")
            .and.resolveTo({ options: [option] });
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [{
                name: "person",
                component: {
                    class: "TypeaheadInputComponent",
                    config: {
                        sourceType: "namedQuery",
                        queryId: "party",
                        valueMode: "value",
                        displayValueOnSelect: true,
                        requireSelection: false,
                        minChars: 1
                    }
                },
                model: { class: "TypeaheadInputModel", config: {} }
            }]
        };
        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        component.displayControl.setValue("Tom");
        const [suggestion] = await firstValueFrom(component.suggestions$);
        expect(suggestion.label).toBe(option.label);

        component.onSelect({ item: suggestion } as TypeaheadMatch);
        expect(input.value).toBe(option.value);
        input.dispatchEvent(new Event("blur"));
        await fixture.whenStable();

        expect(input.value).toBe(option.value);
        expect(component.model!.getValue()).toBe(option.value);
        expect(component.selectedItem()?.raw).toEqual(option.raw);
    });

    for (const requireSelection of [false, true]) {
        it(`preserves a whitespace-only selection on blur and allows clearing it (requireSelection=${requireSelection})`, async () => {
            const option: TypeaheadOption = { label: "Unspecified", value: "   ", sourceType: "static" };
            const { fixture } = await createFormAndWaitForReady({
                name: "testing",
                componentDefinitions: [{
                    name: "status",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: { sourceType: "static", staticOptions: [option], valueMode: "value", displayValueOnSelect: true, requireSelection }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }]
            });
            const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
            const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;

            component.onSelect({ item: option } as TypeaheadMatch);
            expect(input.value).toBe(option.value);
            input.dispatchEvent(new Event("blur"));
            expect(component.model!.getValue()).toBe(option.value);

            input.value = "";
            input.dispatchEvent(new Event("input"));
            input.dispatchEvent(new Event("blur"));
            expect(component.model!.getValue()).toBeNull();
        });
    }

    it("renders external provider suggestions", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        spyOn(typeaheadDataService, "searchExternal").and.resolveTo([
            {
                label: "Australia",
                value: "Australia",
                sourceType: "external",
                raw: {
                    utf8_name: "Australia"
                }
            }
        ]);

        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "country_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "external",
                            provider: "geonamesCountries",
                            resultArrayProperty: "response.docs",
                            labelField: "utf8_name",
                            valueField: "utf8_name",
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("aus");
        const options = await firstValueFrom(component.suggestions$);
        expect(options[0]?.label).toBe("Australia");
        expect(typeaheadDataService.searchExternal).toHaveBeenCalledWith(
            "geonamesCountries",
            "aus",
            "response.docs",
            "utf8_name",
            "utf8_name"
        );
    });

    it("calls service lookup for service-backed typeahead sources", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        spyOn(typeaheadDataService, "searchService").and.resolveTo([
            {
                label: "Jane Doe",
                value: "party-1",
                sourceType: "service",
                raw: { id: "party-1" }
            }
        ]);

        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "service_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "service",
                            serviceId: "contributors",
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("jan");
        const options = await firstValueFrom(component.suggestions$);

        expect(options[0]?.label).toBe("Jane Doe");
        expect(typeaheadDataService.searchService).toHaveBeenCalledWith("contributors", "jan", 0, 25);
    });

    it("resolves pre-populated historical vocabulary labels in hide mode", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        const searchVocabularyEntries = spyOn(typeaheadDataService, "searchVocabularyEntries").and.resolveTo([]);

        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "vocab_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "vocabulary",
                            vocabRef: "access-rights",
                            minChars: 1,
                            historicalVocabMode: "hide"
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {
                            value: "legacy"
                        }
                    }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        await fixture.whenStable();
        fixture.detectChanges();

        const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
        expect(input.value).toBe("legacy");
        expect(searchVocabularyEntries).not.toHaveBeenCalled();
    });

    it("hides historical vocabulary suggestions by default", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        spyOn(typeaheadDataService, "searchVocabularyEntries").and.resolveTo([
            { label: "Active", value: "active", sourceType: "vocabulary" },
            { label: "Legacy", value: "legacy", sourceType: "vocabulary", historical: true }
        ]);

        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "vocab_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "vocabulary",
                            vocabRef: "access-rights",
                            minChars: 1
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("a");
        const options = await firstValueFrom(component.suggestions$);
        expect(options.map(option => option.value)).toEqual(["active"]);
        expect(typeaheadDataService.searchVocabularyEntries).toHaveBeenCalledWith("access-rights", "a", 25, 0, false);
    });

    it("requests historical suggestions when the stored vocabulary value is historical in hide mode", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        const searchVocabularyEntries = spyOn(typeaheadDataService, "searchVocabularyEntries").and.callFake(async (
            _vocabRef: string,
            search: string,
            _limit: number,
            _offset: number,
            includeHistoricalValues?: boolean
        ) => {
            if (includeHistoricalValues && (search === "legacy" || search === "leg")) {
                return [
                    { label: "Legacy", value: "legacy", sourceType: "vocabulary", historical: true }
                ];
            }
            return [];
        });

        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "vocab_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "vocabulary",
                            vocabRef: "access-rights",
                            minChars: 1,
                            historicalVocabMode: "hide"
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {
                            value: "legacy"
                        }
                    }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(searchVocabularyEntries).not.toHaveBeenCalled();

        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("leg");
        const options = await firstValueFrom(component.suggestions$);

        expect(options.map(option => option.value)).toEqual(["legacy"]);
        expect(searchVocabularyEntries).toHaveBeenCalledOnceWith("access-rights", "leg", 25, 0, true);
    });

    it("preserves historical vocabulary state for configured optionObject fields", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        const searchVocabularyEntries = spyOn(typeaheadDataService, "searchVocabularyEntries").and.callFake(async (
            _vocabRef: string,
            _search: string,
            _limit: number,
            _offset: number,
            includeHistoricalValues?: boolean
        ) => includeHistoricalValues
            ? [{ label: "Legacy", value: "legacy", sourceType: "vocabulary", historical: true }]
            : []
        );
        const config = {
            sourceType: "vocabulary",
            vocabRef: "access-rights",
            valueMode: "optionObject",
            labelField: "label",
            valueField: "value",
            optionObjectFields: {
                term: "label",
                code: "value"
            },
            minChars: 1,
            historicalVocabMode: "hide"
        } as const;
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "vocab_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.onSelect({
            item: {
                label: "Legacy",
                value: "legacy",
                sourceType: "vocabulary",
                historical: true
            }
        } as TypeaheadMatch);

        const storedValue = (formComponent as any).form.get("vocab_lookup")?.value;
        expect(storedValue).toEqual({
            term: "Legacy",
            code: "legacy",
            sourceType: "vocabulary",
            historical: true
        });

        const reloadedConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "vocab_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: { value: storedValue }
                    }
                }
            ]
        };
        const { fixture: reloadedFixture } = await createFormAndWaitForReady(reloadedConfig);
        const reloadedComponent = reloadedFixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        searchVocabularyEntries.calls.reset();

        reloadedComponent.displayControl.setValue("leg");
        const options = await firstValueFrom(reloadedComponent.suggestions$);

        expect(options.map(option => option.value)).toEqual(["legacy"]);
        expect(searchVocabularyEntries).toHaveBeenCalledOnceWith("access-rights", "leg", 25, 0, true);
    });

    it("retains historical vocabulary suggestions in disable mode", async () => {
        const typeaheadDataService = TestBed.inject(TypeaheadDataService);
        spyOn(typeaheadDataService, "searchVocabularyEntries").and.resolveTo([
            { label: "Active", value: "active", sourceType: "vocabulary" },
            { label: "Legacy", value: "legacy", sourceType: "vocabulary", historical: true },
            { label: "Other Legacy", value: "other-legacy", sourceType: "vocabulary", historical: true }
        ]);

        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "vocab_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "vocabulary",
                            vocabRef: "access-rights",
                            minChars: 1,
                            historicalVocabMode: "disable"
                        }
                    },
                    model: {
                        class: "TypeaheadInputModel",
                        config: {
                            value: "legacy"
                        }
                    }
                }
            ]
        };

        const { fixture } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.displayControl.setValue("leg");
        const options = await firstValueFrom(component.suggestions$);
        expect(options.map(option => option.value)).toEqual(["active", "legacy", "other-legacy"]);
        expect(typeaheadDataService.searchVocabularyEntries).toHaveBeenCalledWith("access-rights", "leg", 25, 0, true);
        expect(options[1]?.disabled).toBeTrue();
        expect(options[2]?.disabled).toBeTrue();
    });

    it("does not select disabled historical vocabulary suggestions", async () => {
        const formConfig: FormConfigFrame = {
            name: "testing",
            componentDefinitions: [
                {
                    name: "vocab_lookup",
                    component: {
                        class: "TypeaheadInputComponent",
                        config: {
                            sourceType: "vocabulary",
                            vocabRef: "access-rights",
                            minChars: 1,
                            historicalVocabMode: "disable"
                        }
                    },
                    model: { class: "TypeaheadInputModel", config: {} }
                }
            ]
        };

        const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
        const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;
        component.onSelect({
            item: {
                label: "Legacy",
                value: "legacy",
                sourceType: "vocabulary",
                historical: true,
                disabled: true
            }
        } as TypeaheadMatch);

        expect((formComponent as any).form.get("vocab_lookup")?.value).toBeNull();
    });

    it("displays translated placeholder", async () => {
      const translationMapItems = {
        '@lookup-placeholder-party': "Start typing a party name...",
      }
      await registerTranslations(translationMapItems);

      const formConfig: FormConfigFrame = {
        name: "testing",
        componentDefinitions: [
          {
            name: "person_lookup",
            component: {
              class: "TypeaheadInputComponent",
              config: {
                sourceType: "static",
                staticOptions: [{ label: "Jane Doe", value: "jane" }],
                placeholder: '@lookup-placeholder-party',
              }
            },
            model: {
              class: "TypeaheadInputModel",
              config: {}
            }
          }
        ]
      };
      const { fixture } = await createFormAndWaitForReady(formConfig);

      const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
      expect(input.placeholder).toEqual("Start typing a party name...");

      expect(translationService.t).toHaveBeenCalledWith('@lookup-placeholder-party');
    });
  it("stores free text entered after selecting from lookup when requireSelection is false", async () => {
    const formConfig: FormConfigFrame = {
      name: "testing",
      componentDefinitions: [
        {
          name: "person_lookup",
          component: {
            class: "TypeaheadInputComponent",
            config: {
              sourceType: "static",
              valueMode: "optionObject",
              staticOptions: [{label: "Item 1", value: "item1"}],
              requireSelection: false,
            }
          },
          model: {
            class: "TypeaheadInputModel",
            config: {}
          }
        }
      ]
    };

    const {fixture, formComponent} = await createFormAndWaitForReady(formConfig);
    const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
    const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;

    // Select item from lookup
    component.onSelect({
      item: {
        label: "Item 1",
        value: "item1",
        sourceType: "static"
      }
    } as TypeaheadMatch);

    expect((formComponent as any).form.get("person_lookup")?.value).toEqual({
      label: "Item 1",
      value: "item1",
      sourceType: "static"
    });
    expect((formComponent as any).form.get("person_lookup")?.dirty).toBeTrue();
    expect(input.value).toBe("Item 1");

    // Change to free text entry
    input.value = "Custom Entry";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new Event("blur"));
    await fixture.whenStable();

    const value = (formComponent as any).form.value?.person_lookup;
    expect(value).toEqual({
      label: "Custom Entry",
      value: "Custom Entry",
      sourceType: "freeText"
    });
    expect((formComponent as any).form.get("person_lookup")?.dirty).toBeTrue();
  });
  it("should store free text entered after selecting from lookup in a group when requireSelection is false", async () => {
    const formConfig: FormConfigFrame = {
      name: "testing",
      debugValue: false,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: "redbox-form form",
      componentDefinitions: [
        {
          name: "related_services",
          component: {
            class: "RepeatableComponent", config: {
              elementTemplate: {
                name: "",
                component: {
                  class: "GroupComponent", config: {
                    componentDefinitions: [
                      {
                        name: "related_title",
                        component: {
                          class: 'TypeaheadInputComponent',
                          config: {
                            sourceType: "static",
                            valueMode: "optionObject",
                            staticOptions: [{label: "Item 1", value: "item1"}],
                            requireSelection: false,
                            placeholder: '@lookup-placeholder-service',
                            minChars: 1,
                            debounceMs: 250,
                            maxResults: 25,
                            label: "@dataPublication-related-service-title",
                            wrapperCssClasses: "rb-form-related-link-inline__field"
                          },
                        },
                        model: {class: "TypeaheadInputModel"},
                        layout: {
                          class: "InlineLayout",
                          config: {
                            label: "@dataPublication-related-service-title",
                          }
                        }
                      },
                    ]
                  }
                },
                model: {class: "GroupModel"},
                layout: {class: "RepeatableElementLayout"}
              }
            }
          },
          layout: {
            class: "DefaultLayout",
            config: {
              label: "@dataPublication-related-services",
              helpText: "@dataPublication-related-services-help",
            }
          },
          model: {
            class: "RepeatableModel",
            config: {value: [{related_title: {label: "", value: "", sourceType: "static"}}]}
          }
        }
      ]
    };

    const {fixture, formComponent} = await createFormAndWaitForReady(formConfig);

    const compiled = fixture.nativeElement as HTMLElement;
    let inputElements = compiled.querySelectorAll('input');
    expect(Array.from(inputElements)).toHaveSize(1);

    const input = inputElements[0];

    const component = fixture.debugElement.query(By.directive(TypeaheadInputComponent)).componentInstance as TypeaheadInputComponent;

    // Select item from lookup
    component?.onSelect({
      item: {
        label: "Item 1",
        value: "item1",
        sourceType: "static"
      }
    } as TypeaheadMatch);

    expect((formComponent as any).form.value).toEqual({related_services: [{related_title: {
        label: "Item 1",
        value: "item1",
        sourceType: "static"
      }}]});
    expect((formComponent as any).form.get("related_services")?.dirty).toBeTrue();
    expect(input.value).toBe("Item 1");

    // Change to free text entry
    input.value = "Custom Entry";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new Event("blur"));
    await fixture.whenStable();

    expect((formComponent as any).form.value).toEqual({related_services: [{related_title: {
      label: "Custom Entry",
      value: "Custom Entry",
      sourceType: "freeText"
    }}]});
    expect((formComponent as any).form.get("related_services")?.dirty).toBeTrue();
  });
});

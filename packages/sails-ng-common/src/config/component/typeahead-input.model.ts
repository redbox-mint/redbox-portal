import type { MetadataValueTypes } from '../form-config.outline';
import type { EditorDiagnostic } from "../../schema-assist.model";
import { FieldModelConfig, FieldModelDefinition } from "../field-model.model";
import { FormComponentDefinition } from "../form-component.model";
import { FormConfigVisitorOutline } from "../visitor/base.outline";
import {
    FieldComponentConfigKind,
    FieldComponentDefinitionKind,
    FieldModelConfigKind,
    FieldModelDefinitionKind,
    FormComponentDefinitionKind
} from "../shared.outline";
import { FieldComponentConfig, FieldComponentDefinition } from "../field-component.model";
import { AvailableFieldLayoutDefinitionOutlines } from "../dictionary.outline";
import type { HistoricalVocabMode } from "./dropdown-input.outline";
import {
    TypeaheadInputComponentName,
    TypeaheadInputDefaultNoResultsMessageKey,
    TypeaheadInputFieldComponentConfigOutline,
    TypeaheadInputFieldComponentDefinitionOutline,
    TypeaheadInputFieldModelConfigOutline,
    TypeaheadInputFieldModelDefinitionOutline,
    TypeaheadInputFormComponentDefinitionOutline,
    TypeaheadInputPermissiveFieldComponentConfigOutline,
    TypeaheadInputModelName,
    TypeaheadInputModelValueType,
    TypeaheadOption,
    TypeaheadSourceType,
    TypeaheadValueMode
} from "./typeahead-input.outline";

/* Typeahead Input Component */

export class TypeaheadInputFieldComponentConfig extends FieldComponentConfig implements TypeaheadInputPermissiveFieldComponentConfigOutline {
    sourceType: TypeaheadSourceType = "static";
    staticOptions: TypeaheadOption[] = [];
    vocabRef?: string;
    queryId?: string;
    serviceId?: string;
    provider?: string;
    resultArrayProperty?: string;
    labelField?: string;
    labelTemplate?: string;
    valueField?: string;
    displayValueOnSelect?: boolean;
    minChars = 2;
    debounceMs = 250;
    maxResults = 25;
    requireSelection = false;
    valueMode: TypeaheadValueMode = "value";
    // Optional projection used by optionObject mode when forms need a custom
    // stored object instead of label/value/sourceType.
    optionObjectFields?: Record<string, string>;
    freeTextValueMode?: "string";
    optionObjectPropertyTypes?: Readonly<Record<string, MetadataValueTypes>>;
    cacheResults = true;
    multiSelect = false;
    placeholder?: string;
    noResultsMessageKey = TypeaheadInputDefaultNoResultsMessageKey;
    readOnlyAfterSelect?: boolean;
    historicalVocabMode?: HistoricalVocabMode;
    lookupDiagnostics?: EditorDiagnostic[];

    constructor() {
        super();
    }
}

export class TypeaheadInputFieldComponentDefinition extends FieldComponentDefinition implements TypeaheadInputFieldComponentDefinitionOutline {
    class = TypeaheadInputComponentName;
    config?: TypeaheadInputFieldComponentConfigOutline;

    constructor() {
        super();
    }

    async accept(visitor: FormConfigVisitorOutline) {
        await visitor.visitTypeaheadInputFieldComponentDefinition(this);
    }
}

/* Typeahead Input Model */

export class TypeaheadInputFieldModelConfig extends FieldModelConfig<TypeaheadInputModelValueType> implements TypeaheadInputFieldModelConfigOutline {
    constructor() {
        super();
    }
}

export class TypeaheadInputFieldModelDefinition extends FieldModelDefinition<TypeaheadInputModelValueType> implements TypeaheadInputFieldModelDefinitionOutline {
    class = TypeaheadInputModelName;
    config?: TypeaheadInputFieldModelConfigOutline;

    constructor() {
        super();
    }

    async accept(visitor: FormConfigVisitorOutline) {
        await visitor.visitTypeaheadInputFieldModelDefinition(this);
    }
}

/* Typeahead Input Form Component */

export class TypeaheadInputFormComponentDefinition extends FormComponentDefinition implements TypeaheadInputFormComponentDefinitionOutline {
    public component!: TypeaheadInputFieldComponentDefinitionOutline;
    public model?: TypeaheadInputFieldModelDefinitionOutline;
    public layout?: AvailableFieldLayoutDefinitionOutlines;

    constructor() {
        super();
    }

    async accept(visitor: FormConfigVisitorOutline) {
        await visitor.visitTypeaheadInputFormComponentDefinition(this);
    }
}

export const TypeaheadInputMap = [
    { kind: FieldComponentConfigKind, def: TypeaheadInputFieldComponentConfig },
    { kind: FieldComponentDefinitionKind, def: TypeaheadInputFieldComponentDefinition, class: TypeaheadInputComponentName },
    { kind: FieldModelConfigKind, def: TypeaheadInputFieldModelConfig },
    { kind: FieldModelDefinitionKind, def: TypeaheadInputFieldModelDefinition, class: TypeaheadInputModelName },
    { kind: FormComponentDefinitionKind, def: TypeaheadInputFormComponentDefinition, class: TypeaheadInputComponentName },
];

export const TypeaheadInputDefaults = {
    [FormComponentDefinitionKind]: {
        [TypeaheadInputComponentName]: {
            [FieldComponentDefinitionKind]: TypeaheadInputComponentName,
            [FieldModelDefinitionKind]: TypeaheadInputModelName,
        },
    },
};

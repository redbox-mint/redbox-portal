import { ChangeDetectorRef, Component, DestroyRef, ElementRef, inject, ViewChild } from '@angular/core';
import {
  layoutQuestionTree,
  treeBranches,
  treeNodeHeight,
  treeNodeWidth,
  treeReachable,
  type TreeOrientation,
} from './form-config-question-tree-layout';
import {
  issueCount,
  questionLabel,
  simulateQuestionTree,
  type QuestionTreeAnswer,
  type TreeEdge,
  type TreeInspection,
  type TreeQuestion,
} from './form-config-question-tree';

import { isObject, json, type Draft, type Node } from './form-config-draft';
import {
  FormConfigQuestionTreeQuestionEditor,
  type TreeEditEvent,
} from './form-config-question-tree-question-editor.component';
import { FormConfigQuestionTreeAssets, type TreeAssetRequest } from './form-config-question-tree-assets.component';
import {
  deleteTreeAnswer,
  deleteTreeQuestion,
  groupTreeChanges,
  questionTreeWarnings,
  QuestionTreeDraft,
  ruleAudience,
  shortTreeAnswer,
  treeUsage,
  treeUsageLabel,
  type FollowUpChoice,
  type TreeConfig,
  type TreeReviewItem,
} from './form-config-question-tree-edit';
import { endTreeSentence } from './form-config-question-tree-rule';
import {
  defaultTreeReferenceAction,
  manualReferenceUpdate,
  requiresTreeReferenceChoice,
  treeReferences,
  type TreeReference,
  type TreeReferenceAction,
  type TreeReferenceChange,
} from './form-config-question-tree-references';

type TreeTab = 'flow' | 'simulate' | 'outcomes';

interface BuilderEdit {
  draft: Draft;
  node: Node;
  translate: (key: string, fallback: string) => string;
  label: (node: Node) => string;
  apply: (
    config: TreeConfig,
    references: TreeReference[],
    actions: Map<string, TreeReferenceAction>
  ) => Promise<string | undefined>;
}

@Component({
  selector: 'form-config-question-tree-dialog',
  standalone: true,
  imports: [FormConfigQuestionTreeQuestionEditor, FormConfigQuestionTreeAssets],
  templateUrl: './form-config-question-tree-dialog.component.html',
  styleUrls: [
    './form-config-question-tree-dialog.component.scss',
    './form-config-question-tree-diagram.scss',
    './form-config-question-tree-edit.scss',
    './form-config-question-tree-review.scss',
  ],
})
export class FormConfigQuestionTreeDialog {
  @ViewChild('dialog', { static: true }) dialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('header', { static: true }) header!: ElementRef<HTMLElement>;
  @ViewChild('live', { static: true }) live!: ElementRef<HTMLElement>;
  @ViewChild('reviewDialog', { static: true }) reviewDialog!: ElementRef<HTMLDialogElement>;
  @ViewChild(FormConfigQuestionTreeQuestionEditor) questionEditor?: FormConfigQuestionTreeQuestionEditor;
  @ViewChild('canvas') canvas?: ElementRef<HTMLElement>;
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private dismiss?: (repair: boolean) => void;
  private repair = false;
  private fitted = false;
  private drag?: { id: number; x: number; y: number; left: number; top: number };
  readonly nodeWidth = treeNodeWidth;
  readonly nodeHeight = treeNodeHeight;
  readonly questionLabel = questionLabel;
  readonly issueCount = issueCount;

  tree!: TreeInspection;
  graph!: ReturnType<typeof layoutQuestionTree>;
  branches: ReturnType<typeof treeBranches> = [];
  simulation!: ReturnType<typeof simulateQuestionTree>;
  answers = new Map<number, QuestionTreeAnswer>();
  ancestors = new Set<number>();
  descendants = new Set<number>();
  name = '';
  tab: TreeTab = 'flow';
  branch = -1;
  selected?: number;
  nodeStop?: number;
  orientation: TreeOrientation = 'down';
  scale = 1;
  outline = false;
  overlay = false;
  narrow = false;
  editing = false;
  copy?: QuestionTreeDraft;
  private edit?: BuilderEdit;
  private questionOrder: unknown[] = [];
  invalidField = false;
  warnings: TreeReviewItem[] = [];
  jumpQuery = '';
  reviewMode: 'review' | 'close' = 'review';
  reviewItems: TreeReviewItem[] = [];
  references: TreeReference[] = [];
  referenceActions = new Map<string, TreeReferenceAction>();
  referenceLocation?: TreeReference;
  proposal?: TreeConfig;
  proposalIssue = '';
  proposalErrors = 0;
  applying = false;
  deletion?: { index: number; row?: number; choice?: FollowUpChoice };
  readonly requiresChoice = requiresTreeReferenceChoice;
  readonly manualEdits = new Map<string, Record<string, string>>();
  asset?: TreeAssetRequest;
  replacement = '';
  reviewTrigger?: HTMLElement;
  readonly usageLabel = treeUsageLabel;
  readonly sourceJson = json;

  show(
    tree: TreeInspection,
    name: string,
    tab: TreeTab,
    selected: number | undefined,
    dismiss: (repair: boolean) => void,
    edit?: BuilderEdit
  ): void {
    this.edit = edit;
    this.copy =
      edit &&
      new QuestionTreeDraft(
        (edit.node.definition.component.config ?? {}) as TreeConfig,
        edit.node.definition.name ?? '',
        edit.translate
      );
    this.tree = this.copy?.inspect() ?? tree;
    this.warnings = this.copy ? questionTreeWarnings(this.tree) : [];
    this.questionOrder = [...(this.copy?.questions ?? [])];
    this.name = name;
    this.tab = tab;
    this.dismiss = dismiss;
    this.branches = treeBranches(this.tree);
    const media = window.matchMedia('(max-width: 480px)');
    this.narrow = this.outline = media.matches;
    const size = () => {
      this.narrow = media.matches;
      this.cdr.detectChanges();
    };
    media.addEventListener('change', size);
    this.destroy.onDestroy(() => media.removeEventListener('change', size));
    this.simulation = simulateQuestionTree(this.tree, this.answers);
    this.refreshGraph();
    if (selected !== undefined) this.select(selected, false);
    this.cdr.detectChanges();
    const dialog = this.dialog.nativeElement;
    dialog.showModal();
    const headerSize = new ResizeObserver(([entry]) => {
      dialog.style.scrollPaddingBlockStart =
        (entry.borderBoxSize[0].blockSize || dialog.querySelector<HTMLElement>('.qt-sim-summary')?.offsetHeight || 0) +
        'px';
    });
    headerSize.observe(this.header.nativeElement);
    this.destroy.onDestroy(() => headerSize.disconnect());
    this.fit(false);
    if (selected !== undefined && tab === 'flow') {
      this.focusSelection(false);
      this.focusNode(selected);
    }
  }

  closed(): void {
    this.dismiss?.(this.repair);
  }

  close(repair = false): void {
    if (this.applying) return;
    this.repair = repair;
    if (this.changeCount || this.invalidField || this.copy?.questions.some(q => this.copy!.incomplete(q))) {
      this.openReview('close');
      return;
    }
    this.dialog.nativeElement.close();
  }

  cancel(event: Event): void {
    event.preventDefault();
    if (this.editing && this.tab === 'flow') this.closeQuestion();
    else this.close();
  }

  get containingBranch() {
    return this.branches.findIndex(branch => this.selected !== undefined && branch.nodes.has(this.selected));
  }

  showSelectionBranch(): void {
    this.branchFocus(this.containingBranch);
    if (this.selected !== undefined) this.focusNode(this.selected);
  }

  get editable(): boolean {
    const config = this.copy?.config;
    return (
      !!this.copy &&
      (config?.questions === undefined ||
        (Array.isArray(config.questions) && this.copy.questions.length === this.tree.questions.length)) &&
      (config?.availableOutcomes === undefined ||
        (this.copy.outcomes.length === this.tree.outcomes.length && Array.isArray(config.availableOutcomes))) &&
      (config?.availableMeta === undefined ||
        (isObject(config.availableMeta) && Object.values(config.availableMeta).every(group => isObject(group))))
    );
  }

  get panelQuestion() {
    return this.selected === undefined ? undefined : this.tree.questions[this.selected];
  }

  get changeCount(): number {
    return this.reviewItems.length || Number(this.copy?.changed || false);
  }

  get answersToJump() {
    const query = this.jumpQuery.trim().toLocaleLowerCase();
    return this.tree.questions.filter(
      question =>
        questionLabel(question).toLocaleLowerCase().includes(query) ||
        question.definition.id.toLocaleLowerCase().includes(query)
    );
  }

  openQuestion(): void {
    if (!this.editable || !this.panelQuestion) return;
    this.editing = true;
    this.cdr.detectChanges();
    this.questionEditor?.focus('qt-edit-title');
  }

  closeQuestion(): void {
    this.editing = false;
    this.invalidField = false;
    this.cdr.detectChanges();
    if (this.selected !== undefined) this.focusNode(this.selected);
    this.dialog.nativeElement.querySelector<HTMLElement>('#qt-edit-question')?.focus({ preventScroll: true });
  }

  addQuestion(): void {
    if (!this.editable) return;
    const selected = this.copy!.addQuestion();
    this.refreshEdit({ selected, message: 'Question added.' });
    this.openQuestion();
    this.questionEditor?.focus('qt-question-prompt');
  }

  refreshEdit(options: TreeEditEvent = {}): void {
    if (!this.copy) return;
    const previousSelection = this.selected === undefined ? undefined : this.questionOrder[this.selected];
    if (options.invalid !== undefined) this.invalidField = options.invalid;
    if (options.choice) {
      const { question, before, after } = options.choice;
      const answer = this.answers.get(question);
      if (Array.isArray(answer))
        this.answers.set(
          question,
          answer.flatMap(value => (value !== before ? [value] : after ? [after] : []))
        );
      else if (answer === before) {
        if (after) this.answers.set(question, after);
        else this.answers.delete(question);
      }
    }
    this.answers = new Map(
      [...this.answers].flatMap<[number, QuestionTreeAnswer]>(([index, answers]) => {
        const selected = this.copy!.questions.indexOf(
          this.questionOrder[index] as (typeof this.copy.questions)[number]
        );
        if (selected < 0) return [];
        const draft = this.copy!.questions[selected];
        const values = draft.answers.map(answer => answer.value);
        if (draft.answersMax === 1) {
          const answer = Array.isArray(answers) ? answers.find(value => values.includes(value)) : answers;
          return answer && values.includes(answer) ? [[selected, answer]] : [];
        }
        return [
          [
            selected,
            (Array.isArray(answers) ? answers : [answers])
              .filter(value => values.includes(value))
              .slice(0, Math.max(0, draft.answersMax)),
          ],
        ];
      })
    );
    const branchLabel = this.branches[this.branch]?.label;
    this.tree = this.copy.inspect();
    this.warnings = questionTreeWarnings(this.tree);
    this.questionOrder = [...this.copy.questions];
    this.branches = treeBranches(this.tree);
    this.branch = this.branches.findIndex(branch => branch.label === branchLabel);
    const selected = options.selected ?? (previousSelection ? this.questionOrder.indexOf(previousSelection) : -1);
    if (selected >= 0) {
      this.select(selected, false);
      if (options.selected !== undefined && this.selectionOutsideBranch) this.branch = -1;
    }
    this.refreshGraph();
    this.simulation = simulateQuestionTree(this.tree, this.answers);
    if (!this.tree.errors.length) {
      for (const index of this.answers.keys()) if (!this.simulation.active.has(index)) this.answers.delete(index);
    }
    this.refreshProposal();
    this.cdr.detectChanges();
    if (options.message) this.announce(options.message);
  }

  startDelete(row?: number): void {
    if (this.selected === undefined) return;
    const affected =
      row === undefined
        ? treeReachable(this.selected, this.tree.edges, 'descendants')
        : deleteTreeAnswer(this.copy!.config, this.tree, this.selected, row, 'keep').dependent;
    this.dependentQuestions = [...affected].sort((a, b) => a - b);
    this.deletion = { index: this.selected, row };
    this.asset = undefined;
    this.openReview('review');
  }

  startAsset(request: TreeAssetRequest): void {
    this.asset = request;
    this.deletion = undefined;
    this.replacement = '';
    this.openReview('review');
  }

  dependentQuestions: number[] = [];
  get followUpCount(): number {
    return this.dependentQuestions.length;
  }
  get followUpNumbers(): string {
    return this.dependentQuestions.map(i => 'Q' + (i + 1)).join(', ');
  }

  get selectedForDeletion() {
    return this.deletion === undefined ? undefined : this.tree.questions[this.deletion.index];
  }
  get destructive(): boolean {
    return (
      !!this.deletion ||
      (!!this.asset && this.asset.kind !== 'value') ||
      this.reviewItems.some(item => item.destructive)
    );
  }

  get assetLabel(): string {
    const asset = this.asset;
    if (!asset) return '';
    if (asset.kind === 'group') return asset.value;
    const outcome = this.copy!.outcomes.find(item => item.value === asset.value);
    return asset.group === undefined
      ? this.tree.outcomeLabel(asset.value, outcome?.label)
      : this.tree.tagLabel(asset.group, asset.value);
  }

  get assetOptions(): Array<{ value: string; label: string }> {
    const asset = this.asset;
    if (!asset) return [];
    const items =
      asset.group === undefined
        ? this.copy!.outcomes.map(item => ({
            value: item.value,
            label: this.tree.outcomeLabel(item.value, item.label),
          }))
        : Object.keys(this.copy!.metadata[asset.group]).map(value => ({
            value,
            label: this.tree.tagLabel(asset.group!, value),
          }));
    return items.filter(item => item.value !== asset.value);
  }

  get assetUses() {
    if (!this.asset || !this.copy) return [];
    if (this.asset.kind !== 'group') return treeUsage(this.copy.config, this.asset.group, this.asset.value);
    const group = this.asset.group!;
    return this.copy.questions.flatMap((question, index) => {
      const answers = question.answers.flatMap((answer, row) => (answer.meta?.[group] ? [row] : []));
      return answers.length ? [{ index, answers }] : [];
    });
  }

  get removeTagValue(): string {
    let value = '__remove_tag__';
    while (this.assetOptions.some(item => item.value === value)) value += '_';
    return value;
  }

  assetChange(value: string): void {
    this.replacement = value;
    this.refreshProposal();
  }

  private previewAsset(): { config?: TreeConfig; change?: TreeReferenceChange; item?: TreeReviewItem } {
    const asset = this.asset!;
    const copy = this.copy!;
    const replacement =
      asset.kind === 'delete' && asset.group !== undefined && this.replacement === this.removeTagValue
        ? ''
        : this.replacement;
    const uses = this.assetUses;
    const group = asset.group;
    if (
      asset.kind === 'value' &&
      (!replacement.trim() || replacement === asset.value || this.assetOptions.some(item => item.value === replacement))
    )
      return {};
    if (asset.kind === 'delete' && uses.length && !this.replacement) return {};
    const updated = new QuestionTreeDraft(copy.config, copy.name, copy.translate);
    if (asset.kind === 'group') {
      for (const use of uses)
        for (const row of use.answers) updated.setTag(updated.questions[use.index].answers[row], group!, '');
      delete updated.metadata[group!];
    } else {
      const value = asset.value;
      if (group === undefined)
        updated.outcomes.splice(
          updated.outcomes.findIndex(item => item.value === value),
          1
        );
      else {
        const entries = Object.entries(updated.metadata[group]);
        updated.metadata[group] = Object.fromEntries(
          entries.flatMap(([key, label]) =>
            key !== value
              ? [[key, label]]
              : asset.kind === 'value'
                ? [[replacement, label ?? this.tree.tagLabel(group, value)]]
                : []
          )
        );
      }
      updated.replaceUsage(group, value, replacement);
    }
    return {
      config: updated.config,
      change:
        asset.kind === 'group'
          ? undefined
          : {
              oldValue: asset.value,
              newValue: replacement || undefined,
              kind: group === undefined ? 'outcome' : 'tag',
              group,
            },
      item: {
        text:
          asset.kind === 'value'
            ? `Change stored value “${asset.value}” to “${replacement}” in ${treeUsageLabel(uses)}.`
            : `Delete “${this.assetLabel}” used by ${treeUsageLabel(uses)}.` +
              (replacement
                ? ' Replace it with “' + this.assetOptions.find(item => item.value === replacement)?.label + '”.'
                : ''),
      },
    };
  }

  chooseDeletion(choice: FollowUpChoice): void {
    this.deletion!.choice = choice;
    this.refreshProposal();
    const always = this.reviewItems.flatMap(item => (item.note?.includes('now always shows') ? [item.note] : []));
    this.announce(
      always.join(' ') ||
        (choice === 'keep' ? 'Review updated with the inherited rule.' : 'Review updated with the removed follow-ups.')
    );
  }

  private refreshProposal(): void {
    if (!this.copy || !this.edit) return;
    const config = this.copy.config;
    this.proposal = config;
    this.proposalIssue = '';
    this.reviewItems = this.copy.review(this.tree);
    let changes: TreeReferenceChange[] = [...this.copy.questionChanges(), ...this.copy.answerChanges()];
    if (this.deletion) {
      const { index, row, choice } = this.deletion;
      const target = this.tree.questions[index];
      const candidate =
        row === undefined
          ? deleteTreeQuestion(config, this.tree, index, choice ?? 'keep')
          : deleteTreeAnswer(config, this.tree, index, row, choice ?? 'keep');
      this.proposal = choice || !this.followUpCount ? candidate.config : undefined;
      this.reviewItems = this.copy
        .review(this.tree, candidate.rewritten)
        .filter(item => item.question === undefined || !candidate.removed.has(item.question));
      if (row !== undefined) {
        const answer = target.answers[row];
        this.reviewItems.push({ text: `Delete answer “${answer.label}” from Q${index + 1}.`, question: index });
        const change = this.copy.deletedAnswerChange(index, row);
        if (change) {
          changes = changes.filter(item => item.question !== change.question || item.oldValue !== change.oldValue);
          changes.push(change);
        }
      }
      for (const position of [...candidate.removed].sort((a, b) => a - b)) {
        const question = this.copy.questions[position];
        const id = this.copy.originalId(question);
        if (id) {
          changes = changes.filter(change =>
            change.kind === 'answer' ? change.question !== id : change.oldValue !== id
          );
          changes.push({ oldValue: id });
        }
        this.reviewItems.push({
          text: endTreeSentence(
            (position === index ? 'Delete ' : 'Delete follow-up ') + questionLabel(this.tree.questions[position])
          ),
          question: position,
        });
      }
      if (this.proposal) {
        const after = this.copy.inspect(candidate.config);
        for (const position of candidate.rewritten) {
          if (candidate.removed.has(position)) continue;
          const next = after.questions.find(
            question => question.definition.id === this.tree.questions[position].definition.id
          );
          if (!next) continue;
          const number = 'Q' + (position + 1);
          const note =
            next.rule === 'Always shown'
              ? number + ' now always shows. Everyone will be asked this question.'
              : candidate.inherited.has(position)
                ? `${ruleAudience(next.rule, number)}, even without a Q${index + 1} selection.`
                : `People who matched only the removed alternative will no longer see ${number}.`;
          const before = this.tree.questions[position].rule;
          this.reviewItems.push({
            text: endTreeSentence(`Change the rule for ${number}. Before: ${before}. After: ${next.rule}`),
            question: position,
            note,
          });
        }
      }
      this.reviewItems = groupTreeChanges(this.reviewItems);
    } else if (this.asset) {
      const preview = this.previewAsset();
      this.proposal = preview.config;
      this.reviewItems.push(
        preview.item ?? {
          text: (this.asset.kind === 'value' ? 'Change stored value for ' : 'Delete ') + this.assetLabel + '.',
        }
      );
      if (preview.change) changes.push(preview.change);
    }
    if (!this.reviewItems.length && this.copy.changed)
      this.reviewItems.push({ text: 'Change the question tree configuration.' });
    this.proposalErrors =
      this.proposal === config
        ? this.tree.errors.length
        : this.proposal
          ? this.copy.inspect(this.proposal).errors.length
          : 0;
    this.references = treeReferences(this.edit.draft, this.edit.node, changes, this.edit.label, this.edit.translate);
  }

  openReview(mode: 'review' | 'close' = 'review'): void {
    if (!this.edit) return;
    this.reviewMode = mode;
    this.referenceLocation = undefined;
    if (mode === 'review') this.refreshProposal();
    const dialog = this.reviewDialog.nativeElement;
    if (!dialog.open) this.reviewTrigger = document.activeElement as HTMLElement;
    this.cdr.detectChanges();
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('#qt-review-return')?.focus();
  }

  closeReview(cancel = true): void {
    if (this.applying) return;
    this.reviewDialog.nativeElement.close();
    this.manualEdits.clear();
    if (cancel && this.reviewMode === 'review') {
      this.deletion = undefined;
      this.asset = undefined;
      this.referenceActions.clear();
      this.refreshProposal();
    }
    this.reviewTrigger?.focus({ preventScroll: true });
  }

  referenceAction(reference: TreeReference): TreeReferenceAction | undefined {
    return this.referenceActions.get(reference.pointer) ?? defaultTreeReferenceAction(reference);
  }

  selectReference(reference: TreeReference, action: TreeReferenceAction | ''): void {
    if (!action) {
      this.referenceActions.delete(reference.pointer);
      return;
    }
    if (action === 'update' && !reference.manualKeys?.length && (reference.deleted || !reference.updated)) return;
    this.referenceActions.set(reference.pointer, action);
  }

  referenceText(reference: TreeReference, key: string): string {
    const config = (reference.updated ?? reference.current)['config'];
    return this.manualEdits.get(reference.pointer)?.[key] ?? (isObject(config) ? String(config[key]) : '');
  }

  editReference(reference: TreeReference, key: string, value: string): void {
    this.manualEdits.set(reference.pointer, { ...this.manualEdits.get(reference.pointer), [key]: value });
  }

  resolvedReference(reference: TreeReference): TreeReference | undefined {
    if (this.referenceAction(reference) !== 'update' || !reference.manualKeys?.length) return reference;
    return manualReferenceUpdate(reference, this.manualEdits.get(reference.pointer) ?? {});
  }

  showReference(reference?: TreeReference): void {
    this.referenceLocation = reference;
    this.cdr.detectChanges();
    const location = this.reviewDialog.nativeElement;
    (reference
      ? location.querySelector<HTMLElement>('#qt-location-title')
      : location.querySelector<HTMLElement>('#qt-review-return')
    )?.focus();
  }

  reviewQuestion(index: number): void {
    this.closeReview(false);
    this.locate(index);
    this.openQuestion();
  }

  discard(): void {
    this.reviewDialog.nativeElement.close();
    this.dialog.nativeElement.close();
  }

  get cannotApply(): boolean {
    return (
      this.applying ||
      !this.proposal ||
      !this.changeCount ||
      this.invalidField ||
      !!this.proposalErrors ||
      this.references.some(
        reference =>
          requiresTreeReferenceChoice(reference) &&
          (!this.referenceAction(reference) || !this.resolvedReference(reference))
      )
    );
  }

  async apply(): Promise<void> {
    if (this.cannotApply || !this.edit) return;
    const configuration = structuredClone(this.proposal!);
    const references = this.references.map(reference => this.resolvedReference(reference)!);
    const actions = new Map(this.referenceActions);
    this.applying = true;
    this.proposalIssue = '';
    try {
      this.proposalIssue = (await this.edit.apply(configuration, references, actions)) ?? '';
      if (this.destroy.destroyed) return;
      if (!this.proposalIssue) {
        this.reviewDialog.nativeElement.close();
        this.dialog.nativeElement.close();
      }
    } catch {
      this.proposalIssue = 'ReDBox could not check the proposed changes. Try again.';
    } finally {
      this.applying = false;
      if (!this.destroy.destroyed) this.cdr.detectChanges();
    }
  }

  private refreshGraph(): void {
    const branch = this.branches[this.branch];
    const questions = this.visibleQuestions;
    this.graph = layoutQuestionTree(questions, branch?.edges ?? this.tree.edges, this.orientation);
    if (!questions.some(question => question.index === this.nodeStop)) this.nodeStop = questions[0]?.index;
  }

  get visibleQuestions() {
    const branch = this.branches[this.branch];
    return this.tree.questions.filter(question => !branch || branch.nodes.has(question.index));
  }

  get selectionOutsideBranch(): boolean {
    const branch = this.branches[this.branch];
    return this.selected !== undefined && !!branch && !branch.nodes.has(this.selected);
  }

  get selection() {
    return this.selected === undefined || this.selectionOutsideBranch ? undefined : this.tree.questions[this.selected];
  }

  get active() {
    return this.tree.questions.filter(question => this.simulation.active.has(question.index));
  }

  get activeSummary(): string {
    const count = this.simulation.active.size;
    return count + ' active ' + (count === 1 ? 'question' : 'questions');
  }

  get outcomeLabel(): string {
    const outcome = this.simulation.outcome?.outcome;
    return outcome ? this.tree.outcomeLabel(outcome.value, outcome.label) : '';
  }

  get payload(): string {
    return JSON.stringify(this.simulation.outcome, null, 2);
  }

  get tags(): string[] {
    return [
      ...new Set(
        this.simulation.outcome?.meta.flatMap(row =>
          Object.entries(row)
            .filter(([key]) => key !== 'outcome')
            .map(([, tag]) => tag.label || tag.value)
        ) ?? []
      ),
    ];
  }

  get percentage(): number {
    return Math.round(this.scale * 100);
  }

  private announce(message: string): void {
    // Replace the live text once, including when an action repeats the same result.
    this.live.nativeElement.textContent = message;
  }

  chooseTab(tab: TreeTab, focus = false): void {
    this.tab = tab;
    this.cdr.detectChanges();
    if (tab === 'flow') {
      if (this.fitted) this.centerSelection();
      else this.fit(false);
    }
    if (focus) this.dialog.nativeElement.querySelector<HTMLElement>('#qt-tab-' + tab)?.focus();
  }

  showIssues(): void {
    this.chooseTab('flow');
    const issues = this.dialog.nativeElement.querySelector<HTMLDetailsElement>('.qt-issues');
    if (!issues) return;
    issues.open = true;
    issues.querySelector('summary')?.focus();
  }

  tabKey(event: KeyboardEvent): void {
    const tabs: TreeTab[] = ['flow', 'simulate', 'outcomes'];
    const current = tabs.indexOf(this.tab);
    const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!offset && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const index = offset ? (current + offset + tabs.length) % tabs.length : event.key === 'Home' ? 0 : tabs.length - 1;
    this.chooseTab(tabs[index], true);
  }

  keydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    const dialog = this.reviewDialog.nativeElement.open ? this.reviewDialog.nativeElement : this.dialog.nativeElement;
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement | SVGElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]'
      ),
    ].filter(
      element =>
        element.getAttribute('tabindex') !== '-1' &&
        this.isVisibleTabStop(element) &&
        (!(element instanceof HTMLInputElement) ||
          element.type !== 'radio' ||
          element.checked ||
          (!dialog.querySelector(`input[type="radio"][name="${element.name}"]:checked`) &&
            dialog.querySelector(`input[type="radio"][name="${element.name}"]`) === element))
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  private isVisibleTabStop(element: Element): boolean {
    if (element.closest('[hidden], [inert]') || getComputedStyle(element).visibility !== 'visible') return false;
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).display === 'none') return false;
      if (
        parent instanceof HTMLDetailsElement &&
        !parent.open &&
        !parent.querySelector(':scope > summary')?.contains(element)
      )
        return false;
    }
    return true;
  }

  branchFocus(index: number): void {
    this.branch = index;
    this.refreshGraph();
    this.cdr.detectChanges();
    this.fit(false);
    const branch = this.branches[index];
    const outside = this.selectionOutsideBranch
      ? ` Selected Q${this.selected! + 1} is in ${this.branches[this.containingBranch]?.label ?? 'another branch'}.`
      : '';
    this.announce((branch?.label ?? 'All branches') + '. ' + this.visibleQuestions.length + ' questions.' + outside);
  }

  orient(orientation: TreeOrientation): void {
    this.orientation = orientation;
    this.refreshGraph();
    this.cdr.detectChanges();
    this.fit(false);
    this.centerSelection();
    this.announce(orientation === 'down' ? 'Top-down diagram.' : 'Left-right diagram.');
  }

  setOutline(outline: boolean): void {
    this.outline = outline;
    this.cdr.detectChanges();
    if (!outline) {
      if (this.fitted) this.centerSelection();
      else this.fit(false);
    }
    this.announce(outline ? 'Question and trigger outline.' : 'Flow diagram.');
  }

  fit(announce = true): void {
    const canvas = this.canvas?.nativeElement;
    if (!canvas || canvas.clientWidth <= 2 || canvas.clientHeight <= 2) return;
    this.fitted = true;
    this.scale = this.fitScale(this.graph.width, this.graph.height);
    if (this.branch !== -1 && !this.narrow) this.scale = Math.max(0.85, this.scale);
    this.cdr.detectChanges();
    canvas.scrollTo(0, 0);
    if (this.branch !== -1 && !this.centerSelection() && this.narrow)
      this.centerNode(this.graph.nodes[0]?.question.index);
    if (announce) this.announce('Diagram fitted at ' + this.percentage + ' percent.');
  }

  private fitScale(width: number, height: number): number {
    const canvas = this.canvas!.nativeElement;
    return Math.min(1, (canvas.clientWidth - 2) / width, (canvas.clientHeight - 2) / height);
  }

  focusSelection(announce = true): void {
    if (this.selected === undefined || !this.canvas?.nativeElement.clientWidth) return;
    const selected = this.selected;
    const related = new Set([selected]);
    for (const { edge } of this.graph.routes) {
      if (edge.source === selected) related.add(edge.target);
      if (edge.target === selected) related.add(edge.source);
    }
    const nodes = this.graph.nodes.filter(node => related.has(node.question.index));
    if (!nodes.length) return;
    const xs = nodes.map(node => node.x);
    const ys = nodes.map(node => node.y);
    this.scale = Math.max(
      0.85,
      this.fitScale(
        Math.max(...xs) - Math.min(...xs) + this.nodeWidth + 32,
        Math.max(...ys) - Math.min(...ys) + this.nodeHeight + 32
      )
    );
    this.cdr.detectChanges();
    this.centerSelection();
    if (announce) this.announce(`Focused Q${selected + 1} at ${this.percentage} percent.`);
  }

  zoom(factor: number): void {
    const canvas = this.canvas?.nativeElement;
    if (!canvas) return;
    const original = this.scale;
    const floor = this.fitScale(this.graph.width, this.graph.height);
    this.scale = Math.max(Math.min(original, floor), Math.min(2, original * factor));
    if (factor < 1 && this.scale === original) {
      this.announce('Minimum zoom.');
      return;
    }
    const x = (canvas.scrollLeft + canvas.clientWidth / 2) / original;
    const y = (canvas.scrollTop + canvas.clientHeight / 2) / original;
    this.cdr.detectChanges();
    if (!this.centerSelection())
      canvas.scrollTo(x * this.scale - canvas.clientWidth / 2, y * this.scale - canvas.clientHeight / 2);
    this.announce('Diagram at ' + this.percentage + ' percent.');
  }

  startDrag(event: PointerEvent): void {
    if (event.button !== 0 || (event.target as Element).closest('[role="button"]')) return;
    const canvas = this.canvas!.nativeElement;
    this.drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: canvas.scrollLeft,
      top: canvas.scrollTop,
    };
    canvas.setPointerCapture(event.pointerId);
  }

  pan(event: PointerEvent): void {
    if (this.drag?.id !== event.pointerId) return;
    this.canvas?.nativeElement.scrollTo(
      this.drag.left + this.drag.x - event.clientX,
      this.drag.top + this.drag.y - event.clientY
    );
  }

  stopDrag(): void {
    this.drag = undefined;
  }

  select(index: number, announce = true): void {
    if (index !== this.selected) this.invalidField = false;
    this.selected = index;
    this.nodeStop = index;
    const edges = this.tree.edges;
    this.ancestors = treeReachable(index, edges, 'ancestors');
    this.descendants = treeReachable(index, edges, 'descendants');
    if (announce)
      this.announce(
        'Selected Q' +
          (index + 1) +
          '. ' +
          this.ancestors.size +
          ' upstream triggers and ' +
          this.descendants.size +
          ' follow-up questions.'
      );
  }

  nodeKey(event: KeyboardEvent, index: number): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.select(index);
      return;
    }
    const axis =
      event.key === 'ArrowLeft' || event.key === 'ArrowRight'
        ? 'x'
        : event.key === 'ArrowUp' || event.key === 'ArrowDown'
          ? 'y'
          : undefined;
    if (!axis) return;
    event.preventDefault();
    const orthogonal = axis === 'x' ? 'y' : 'x';
    const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const current = this.graph.nodes.find(node => node.question.index === index)!;
    const neighboring = this.graph.nodes.filter(node => (node[axis] - current[axis]) * direction > 0);
    const distance = (node: typeof current) =>
      Math.abs(node[axis] - current[axis]) + 2 * Math.abs(node[orthogonal] - current[orthogonal]);
    const next = neighboring.sort((a, b) => distance(a) - distance(b))[0];
    if (next) this.focusNode(next.question.index);
  }

  locate(index: number): void {
    if (!this.visibleQuestions.some(question => question.index === index)) {
      this.branch = -1;
      this.refreshGraph();
    }
    this.select(index);
    this.chooseTab('flow');
    this.focusSelection(false);
    this.focusNode(index);
  }

  private nodeElement(index: number): SVGElement | HTMLElement | null {
    return this.dialog.nativeElement.querySelector('#qt-node-' + index);
  }

  private focusNode(index: number): void {
    this.nodeStop = index;
    this.cdr.detectChanges();
    const element = this.nodeElement(index);
    element?.focus({ preventScroll: true });
    if (this.outline) element?.scrollIntoView({ block: 'nearest' });
    else this.centerNode(index);
  }

  private centerSelection(): boolean {
    return !!this.selection && this.centerNode(this.selection.index);
  }

  private centerNode(index?: number): boolean {
    if (index === undefined) return false;
    const canvas = this.canvas?.nativeElement;
    const node = this.nodeElement(index);
    if (!canvas?.clientWidth || !node) return false;
    const parent = canvas.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    canvas.scrollBy(
      box.left + box.width / 2 - parent.left - canvas.clientWidth / 2,
      box.top + box.height / 2 - parent.top - canvas.clientHeight / 2
    );
    return true;
  }

  nodeMeta(question: TreeQuestion): string {
    return [
      `Q${question.index + 1}`,
      question.selection,
      question.operators,
      question.issues.length ? issueCount(question.issues.length) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  nodeName(question: TreeQuestion, badge: string): string {
    return [this.nodeMeta(question), question.prompt, badge].filter(Boolean).join(' ');
  }

  edgeName(edge: TreeEdge): string {
    return endTreeSentence(
      `When ${questionLabel(this.tree.questions[edge.source])} ${edge.label}, show ${questionLabel(this.tree.questions[edge.target])}`
    );
  }

  followUps(index: number) {
    return this.tree.edges.filter(edge => edge.source === index);
  }

  wrap(text: string, width: number, count: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(/\s+/)) {
      if (line && line.length + word.length + 1 > width) {
        lines.push(line);
        line = '';
      }
      line += (line ? ' ' : '') + word;
    }
    if (line) lines.push(line);
    const result = lines.slice(0, count);
    const last = result.at(-1);
    if (last !== undefined && (lines.length > count || last.length > width)) {
      result[result.length - 1] = last.slice(0, width - 1) + '…';
    }
    return result;
  }

  private nodeState(index: number): string {
    if (this.selected === undefined || this.selectionOutsideBranch) return '';
    if (index === this.selected) return 'qt-selected';
    if (this.ancestors.has(index)) return 'qt-ancestor';
    if (this.descendants.has(index)) return 'qt-descendant';
    return this.overlay && this.simulation.active.has(index) ? '' : 'qt-dimmed';
  }

  nodeClasses(question: TreeQuestion): string {
    return [
      'qt-node',
      this.nodeState(question.index),
      question.issues.length ? 'qt-invalid' : '',
      this.overlay && this.simulation.active.has(question.index) ? 'qt-path' : '',
    ].join(' ');
  }

  private edgeState(edge: TreeEdge): string {
    if (this.selected === undefined || this.selectionOutsideBranch) return '';
    if (this.ancestors.has(edge.source) && (edge.target === this.selected || this.ancestors.has(edge.target)))
      return 'qt-ancestor';
    if (this.descendants.has(edge.target) && (edge.source === this.selected || this.descendants.has(edge.source)))
      return 'qt-descendant';
    return this.overlay && this.simulation.edges.has(edge) ? '' : 'qt-dimmed';
  }

  edgeClasses(edge: TreeEdge): string {
    return ['qt-edge', this.edgeState(edge), this.overlay && this.simulation.edges.has(edge) ? 'qt-path' : ''].join(
      ' '
    );
  }

  checked(index: number, value: string): boolean {
    const answer = this.answers.get(index);
    return Array.isArray(answer) ? answer.includes(value) : answer === value;
  }

  answer(question: TreeQuestion, value: string, checked: boolean): void {
    const index = question.index;
    if (question.definition.answersMax === 1) {
      this.answers.set(index, value);
    } else {
      const current = this.answers.get(index);
      const selected = new Set(Array.isArray(current) ? current : []);
      if (checked) selected.add(value);
      else selected.delete(value);
      this.answers.set(index, [...selected]);
    }
    const label = shortTreeAnswer(question.answers.find(answer => answer.value === value)?.label ?? value);
    this.updateSimulation(`Q${index + 1} ${label} ${checked ? 'selected' : 'cleared'}. `);
  }

  maximumReached(question: TreeQuestion): boolean {
    const answer = this.answers.get(question.index);
    return Array.isArray(answer) && answer.length >= question.definition.answersMax;
  }

  resetSimulation(): void {
    this.answers.clear();
    this.updateSimulation('Answers cleared. ');
  }

  private updateSimulation(change: string): void {
    this.simulation = simulateQuestionTree(this.tree, this.answers);
    for (const index of this.answers.keys()) if (!this.simulation.active.has(index)) this.answers.delete(index);
    this.announce(
      change +
        this.activeSummary +
        '. ' +
        (this.outcomeLabel ? 'Outcome: ' + this.outcomeLabel + '.' : 'No outcome yet.')
    );
  }

  viewPath(): void {
    const refit = this.branch !== -1;
    this.branch = -1;
    this.overlay = true;
    this.refreshGraph();
    this.chooseTab('flow', true);
    if (refit) this.fit(false);
    this.announce('Simulation path shown in the ' + (this.outline ? 'outline.' : 'diagram.'));
  }

  toggleOverlay(): void {
    this.overlay = !this.overlay;
    this.announce(this.overlay ? 'Simulation path shown.' : 'Simulation path hidden.');
  }
}

import { KeyValuePipe } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, Output } from '@angular/core';
import {
  newTreeValue,
  moveTreeItem,
  shortTreeAnswer,
  type QuestionTreeDraft,
  type TreeRule,
} from './form-config-question-tree-edit';
import { followUpRule } from './form-config-question-tree-rule';
import { FormConfigQuestionTreeRuleEditor } from './form-config-question-tree-rule-editor.component';
import { issueCount, type TreeInspection, type TreeQuestion } from './form-config-question-tree';

export interface TreeEditEvent {
  message?: string;
  selected?: number;
  choice?: { question: number; before: string; after?: string };
  invalid?: boolean;
}

@Component({
  selector: 'form-config-question-tree-question-editor',
  standalone: true,
  imports: [FormConfigQuestionTreeRuleEditor, KeyValuePipe],
  templateUrl: './form-config-question-tree-question-editor.component.html',
  styleUrls: ['./form-config-question-tree-edit.scss', './form-config-question-tree-question-editor.component.scss'],
})
export class FormConfigQuestionTreeQuestionEditor {
  @Input({ required: true }) copy!: QuestionTreeDraft;
  @Input({ required: true }) tree!: TreeInspection;
  @Input({ required: true }) question!: TreeQuestion;
  @Input() narrow = false;
  @Input() changeCount = 0;
  @Output() readonly edited = new EventEmitter<TreeEditEvent>();
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly closeBuilder = new EventEmitter<void>();
  @Output() readonly review = new EventEmitter<void>();
  @Output() readonly deleteAnswer = new EventEmitter<number>();
  @Output() readonly deleteQuestion = new EventEmitter<void>();

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly short = shortTreeAnswer;
  readonly issueCount = issueCount;
  tab: 'question' | 'rules' = 'question';
  followUp = false;
  followAnswers = new Set<string>();
  answerRows = new Set<number>();
  private lastQuestion?: object;
  idIssue = '';
  answerIssues = new Map<number, string>();

  ngOnChanges(): void {
    const current = this.copy.questions[this.question.index];
    if (current === this.lastQuestion) return;
    this.lastQuestion = current;
    this.idIssue = '';
    this.answerIssues.clear();
    this.answerRows.clear();
    this.followUp = false;
    this.followAnswers.clear();
  }

  get current() {
    return this.copy.questions[this.question.index];
  }
  get metadata() {
    return Object.entries(this.copy.metadata);
  }

  get rangeIssue(): string {
    const { answersMin: min, answersMax: max, answers } = this.current;
    if (min < 1 || min > max) return 'Set the minimum between 1 and the maximum.';
    if (max < 1 || max > answers.length) return 'The maximum must be between 1 and the number of answers.';
    return '';
  }

  get singleWarning(): boolean {
    return (
      this.current.answersMax === 1 &&
      this.tree.edges.some(
        edge => edge.source === this.question.index && edge.rule.op === 'only' && edge.rule.a.length > 1
      )
    );
  }

  focus(id: string): void {
    this.cdr.detectChanges();
    this.host.nativeElement.querySelector<HTMLElement>('#' + id)?.focus();
  }

  show(tab: 'question' | 'rules'): void {
    this.tab = tab;
    this.focus('qt-question-tab-' + tab);
  }

  suggestId(): void {
    if (this.copy.suggestId(this.question.index))
      this.edited.emit({ message: 'Question ID suggested from the prompt.' });
  }

  reveal(event: FocusEvent): void {
    if (!(event.target instanceof HTMLElement) || !matchMedia('(max-height: 420px)').matches) return;
    const target = event.target;
    const bounds = target.getBoundingClientRect();
    const sheet = this.host.nativeElement.getBoundingClientRect();
    if (bounds.top < sheet.top + 26 || bounds.bottom > sheet.bottom - 7) target.scrollIntoView({ block: 'center' });
  }

  setPrompt(value?: string): void {
    this.copy.setPrompt(this.question.index, value, this.tree);
    this.edited.emit(value === undefined ? { message: 'Using the prompt translation.' } : {});
  }

  setHelp(value?: string): void {
    this.copy.setHelp(this.question.index, value, this.tree);
    this.edited.emit(value === undefined ? { message: 'Using the help translation.' } : {});
  }

  rename(id: string): void {
    const current = this.current.id;
    this.idIssue = this.copy.renameQuestion(this.question.index, id) ? '' : 'Enter a unique question ID.';
    this.edited.emit({
      invalid: this.invalid,
      message: this.idIssue || (id !== current ? 'Question ID updated in the draft.' : undefined),
    });
  }

  mode(multi: boolean): void {
    if (multi) {
      if (this.current.answers.length < 2) return;
      this.current.answersMax = this.current.answers.length;
    } else {
      this.current.answersMin = this.current.answersMax = 1;
    }
    this.edited.emit({ message: multi ? 'Multiple answers allowed.' : 'One answer allowed.' });
  }

  bounds(key: 'answersMin' | 'answersMax', input: HTMLInputElement): void {
    this.current[key] = Number.isInteger(input.valueAsNumber) ? input.valueAsNumber : 0;
    this.edited.emit({});
  }

  metaLabel(group: string, value: string): string {
    return this.tree.tagLabel(group, value);
  }

  outcomeExists(value: string): boolean {
    return this.copy.outcomes.some(outcome => outcome.value === value);
  }
  tagExists(group: Record<string, string | null>, value: string): boolean {
    return Object.hasOwn(group, value);
  }

  answerFollowUps(value: string): string {
    return [
      ...new Set(
        this.tree.edges
          .filter(
            edge =>
              edge.source === this.question.index &&
              (edge.rule.op === 'notin' ? !edge.rule.a.includes(value) : edge.rule.a.includes(value))
          )
          .map(edge => 'Q' + (edge.target + 1))
      ),
    ].join(', ');
  }

  get invalid(): boolean {
    return !!this.idIssue || !!this.answerIssues.size;
  }

  renameAnswer(row: number, value: string): void {
    const before = this.current.answers[row].value;
    if (!this.copy.renameAnswer(this.question.index, row, value)) {
      const message = 'Enter a unique stored value.';
      this.answerIssues.set(row, message);
      this.edited.emit({ invalid: this.invalid, message });
      return;
    }
    this.answerIssues.delete(row);
    this.edited.emit(
      before === value
        ? { invalid: this.invalid }
        : {
            invalid: this.invalid,
            message: 'Stored value updated in the draft.',
            choice: { question: this.question.index, before, after: value },
          }
    );
  }

  setAnswerLabel(row: number, value?: string): void {
    this.copy.setAnswerLabel(this.question.index, row, value, this.tree);
    this.edited.emit(value === undefined ? { message: 'Using the answer translation.' } : {});
  }

  setOutcome(row: number, value: string): void {
    this.copy.setOutcome(this.current.answers[row], value);
    this.edited.emit({ message: 'Answer outcome updated.' });
  }

  setTag(row: number, group: string, value: string): void {
    this.copy.setTag(this.current.answers[row], group, value);
    this.edited.emit({ message: 'Answer tag updated.' });
  }

  toggleRow(row: number, event: Event): void {
    const details = event.target as HTMLDetailsElement;
    if (!details.open) {
      this.answerRows.delete(row);
      return;
    }
    this.answerRows.add(row);
    const summary = details.querySelector('summary');
    const panel = details.closest('.qt-editor-scroll');
    if (
      document.activeElement === summary &&
      panel &&
      details.getBoundingClientRect().bottom > panel.getBoundingClientRect().bottom
    ) {
      panel.scrollBy(0, details.getBoundingClientRect().top - panel.getBoundingClientRect().top - 8);
    }
  }

  addAnswer(): void {
    const answers = this.current.answers;
    const value = newTreeValue(
      'answer',
      answers.map(answer => answer.value)
    );
    answers.push({ value, label: 'New answer' });
    this.answerRows.add(answers.length - 1);
    this.edited.emit({ message: 'Answer added.' });
    this.focus('qt-answer-label-' + (answers.length - 1));
  }

  moveAnswer(row: number, delta: number): void {
    if (this.invalid || !moveTreeItem(this.current.answers, row, row + delta)) return;
    this.answerRows.delete(row);
    this.answerRows.add(row + delta);
    this.edited.emit({ message: 'Answer moved to position ' + (row + delta + 1) + '.' });
    this.focus('qt-answer-summary-' + (row + delta));
  }

  removeAnswer(row: number): void {
    const before = this.current.answers[row].value;
    if (this.tree.edges.some(edge => edge.source === this.question.index && edge.rule.a.includes(before))) {
      this.deleteAnswer.emit(row);
      return;
    }
    this.copy.deleteAnswer(this.question.index, row, this.question.answers[row].label);
    this.answerIssues.clear();
    this.answerRows = new Set(
      [...this.answerRows].flatMap(index => (index === row ? [] : [index > row ? index - 1 : index]))
    );
    this.edited.emit({
      message: 'Answer removed. Review changes to see affected rules.',
      invalid: this.invalid,
      choice: { question: this.question.index, before },
    });
    this.focus(
      this.current.answers.length
        ? 'qt-answer-summary-' + Math.min(row, this.current.answers.length - 1)
        : 'qt-add-answer'
    );
  }

  openFollowUp(): void {
    this.followUp = !this.followUp;
    this.focus(this.followUp ? 'qt-follow-answer-0' : 'qt-open-followup');
  }

  chooseAnswer(value: string, selected: boolean): void {
    if (selected) this.followAnswers.add(value);
    else this.followAnswers.delete(value);
  }

  addFollowUp(): void {
    const a = this.current.answers.filter(answer => this.followAnswers.has(answer.value)).map(answer => answer.value);
    if (!a.length || this.invalid) return;
    const selected = this.copy.addQuestion(followUpRule(this.current.id, a));
    this.edited.emit({ selected, message: 'Follow-up question added.' });
    this.focus('qt-question-prompt');
  }

  moveQuestion(delta: number): void {
    const selected = this.question.index + delta;
    if (this.invalid || !moveTreeItem(this.copy.questions, this.question.index, selected)) return;
    this.edited.emit({ selected, message: 'Question moved to position ' + (selected + 1) + '.' });
    this.focus('qt-edit-title');
  }

  setRule(rule: TreeRule, message: string, advanced: boolean): void {
    this.copy.setRule(this.current, rule, advanced);
    this.edited.emit({ message });
  }
}

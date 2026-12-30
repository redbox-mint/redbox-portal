import { Component, Input, Output, EventEmitter, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'sort',
  templateUrl: './sort.component.html',
  styleUrls: ['./sort.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class SortComponent {
  @Input() adminPresentation = false;
  @Input() sort: string = '';
  @Input() title: string = '';
  @Input() step: string = '';
  @Input() variable: string = '';
  @Input() secondarySort: string = '';
  @Output() sortChanged = new EventEmitter();

  sortClicked() {
    if (this.sort != null) {
      if (this.sort == 'asc') {
        this.sort = 'desc';
      } else {
        this.sort = 'asc';
      }
    } else {
      this.sort = 'asc';
    }
    this.sortChanged.emit({
      title: this.title,
      variable: this.variable,
      sort: this.sort,
      step: this.step,
      secondarySort: this.secondarySort,
    });
    return false;
  }
}

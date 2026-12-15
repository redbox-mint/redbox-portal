import { of } from 'rxjs';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
export function storageFixture(exportMaxRecords = 10) {
    return {
        log: nothingLogger,
        recordTypes: {
            get: () => {
                throw new Error('No record type in fixture');
            },
        },
        forms: { getFormByName: () => of(null) },
        disks: {
            stagingDisk: () => {
                throw new Error('No staging disk in fixture');
            },
            disk: () => {
                throw new Error('No disk in fixture');
            },
        },
        translate: key => key,
        exportMaxRecords: () => exportMaxRecords,
    };
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic3RvcmFnZUZpeHR1cmUuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi8uLi90ZXN0L2hlbHBlcnMvc3RvcmFnZUZpeHR1cmUudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLEVBQUUsRUFBRSxNQUFNLE1BQU0sQ0FBQztBQUMxQixPQUFPLEVBQUUsYUFBYSxFQUFFLE1BQU0sa0NBQWtDLENBQUM7QUFHakUsTUFBTSxVQUFVLGNBQWMsQ0FBQyxnQkFBZ0IsR0FBRyxFQUFFO0lBQ2xELE9BQU87UUFDTCxHQUFHLEVBQUUsYUFBYTtRQUNsQixXQUFXLEVBQUU7WUFDWCxHQUFHLEVBQUUsR0FBRyxFQUFFO2dCQUNSLE1BQU0sSUFBSSxLQUFLLENBQUMsMkJBQTJCLENBQUMsQ0FBQztZQUMvQyxDQUFDO1NBQ0Y7UUFDRCxLQUFLLEVBQUUsRUFBRSxhQUFhLEVBQUUsR0FBRyxFQUFFLENBQUMsRUFBRSxDQUFDLElBQUksQ0FBQyxFQUFFO1FBQ3hDLEtBQUssRUFBRTtZQUNMLFdBQVcsRUFBRSxHQUFHLEVBQUU7Z0JBQ2hCLE1BQU0sSUFBSSxLQUFLLENBQUMsNEJBQTRCLENBQUMsQ0FBQztZQUNoRCxDQUFDO1lBQ0QsSUFBSSxFQUFFLEdBQUcsRUFBRTtnQkFDVCxNQUFNLElBQUksS0FBSyxDQUFDLG9CQUFvQixDQUFDLENBQUM7WUFDeEMsQ0FBQztTQUNGO1FBQ0QsU0FBUyxFQUFFLEdBQUcsQ0FBQyxFQUFFLENBQUMsR0FBRztRQUNyQixnQkFBZ0IsRUFBRSxHQUFHLEVBQUUsQ0FBQyxnQkFBZ0I7S0FDekMsQ0FBQztBQUNKLENBQUMiLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBvZiB9IGZyb20gJ3J4anMnO1xuaW1wb3J0IHsgbm90aGluZ0xvZ2dlciB9IGZyb20gJ0ByZXNlYXJjaGRhdGFib3gvc2FpbHMtbmctY29tbW9uJztcbmltcG9ydCB0eXBlIHsgU3RvcmFnZUNvbGxhYm9yYXRvcnMgfSBmcm9tICcuLi8uLi9zcmMvY29sbGFib3JhdG9ycy5qcyc7XG5cbmV4cG9ydCBmdW5jdGlvbiBzdG9yYWdlRml4dHVyZShleHBvcnRNYXhSZWNvcmRzID0gMTApOiBTdG9yYWdlQ29sbGFib3JhdG9ycyB7XG4gIHJldHVybiB7XG4gICAgbG9nOiBub3RoaW5nTG9nZ2VyLFxuICAgIHJlY29yZFR5cGVzOiB7XG4gICAgICBnZXQ6ICgpID0+IHtcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKCdObyByZWNvcmQgdHlwZSBpbiBmaXh0dXJlJyk7XG4gICAgICB9LFxuICAgIH0sXG4gICAgZm9ybXM6IHsgZ2V0Rm9ybUJ5TmFtZTogKCkgPT4gb2YobnVsbCkgfSxcbiAgICBkaXNrczoge1xuICAgICAgc3RhZ2luZ0Rpc2s6ICgpID0+IHtcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKCdObyBzdGFnaW5nIGRpc2sgaW4gZml4dHVyZScpO1xuICAgICAgfSxcbiAgICAgIGRpc2s6ICgpID0+IHtcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKCdObyBkaXNrIGluIGZpeHR1cmUnKTtcbiAgICAgIH0sXG4gICAgfSxcbiAgICB0cmFuc2xhdGU6IGtleSA9PiBrZXksXG4gICAgZXhwb3J0TWF4UmVjb3JkczogKCkgPT4gZXhwb3J0TWF4UmVjb3JkcyxcbiAgfTtcbn1cbiJdfQ==
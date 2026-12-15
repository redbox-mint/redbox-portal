import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PersistenceError, persistenceOperation, RBValidationError } from '@researchdatabox/redbox-core/extensions/storage';
import { RecordSchemaPersistenceError } from './recordSchemaCodec.js';
import { storageOperations } from './StoragePersistence.js';
/** Apply the deployed lifecycle and safe-error boundary to the concrete owner. @internal */
export function guardPrismaStorage(app, repository) {
    const guarded = Object.create(repository);
    const reads = new Set([
        'getRecordSchemaArtifact',
        'listRecordSchemaArtifacts',
        'listRecordSchemaReferences',
        'getRecordAudit',
        'getIntegrationAudit',
        'countIntegrationAudit',
        'getMeta',
        'getDeletedRecordMeta',
        'exists',
        'findHarvestRecords',
    ]);
    for (const name of storageOperations.filter(name => name !== 'init')) {
        const method = Reflect.get(repository, name);
        if (name === 'exportAllPlans') {
            // Keep the synchronous Readable contract and own paged IO until the export
            // ends or is destroyed. Returning the admission promise breaks pipeline().
            Reflect.set(guarded, name, (...args) => {
                const output = new PassThrough();
                void persistenceOperation(app, async () => {
                    await pipeline(Reflect.apply(method, repository, args), output);
                }).catch(error => output.destroy(error instanceof PersistenceError
                    ? error
                    : new PersistenceError('storage-read', 'Storage export is unavailable. Review datastore connectivity and permissions.')));
                return output;
            });
            continue;
        }
        // updateDatastream remains a synchronous Observable factory; its subscribed
        // form reads and individual byte operations already have their own owners.
        if (name !== 'getCapabilities' && name !== 'updateDatastream')
            Reflect.set(guarded, name, (...args) => persistenceOperation(app, () => Reflect.apply(method, repository, args)).catch((error) => {
                if (error instanceof PersistenceError || error instanceof RecordSchemaPersistenceError || error instanceof RBValidationError)
                    throw error;
                if (reads.has(name))
                    throw new PersistenceError('storage-read', 'Storage read is unavailable. Review datastore connectivity and permissions.');
                throw new PersistenceError('storage-unknown', 'Storage operation failed. A dispatched write may have applied; reconcile before retrying.');
            }));
    }
    return guarded;
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiZ3VhcmRQcmlzbWFTdG9yYWdlLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vLi4vc3JjL3BlcnNpc3RlbmNlL2d1YXJkUHJpc21hU3RvcmFnZS50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQUUsV0FBVyxFQUFFLE1BQU0sYUFBYSxDQUFDO0FBQzFDLE9BQU8sRUFBRSxRQUFRLEVBQUUsTUFBTSxzQkFBc0IsQ0FBQztBQUNoRCxPQUFPLEVBQUUsZ0JBQWdCLEVBQUUsb0JBQW9CLEVBQUUsaUJBQWlCLEVBQUUsTUFBTSxpREFBaUQsQ0FBQztBQUM1SCxPQUFPLEVBQUUsNEJBQTRCLEVBQUUsTUFBTSx3QkFBd0IsQ0FBQztBQUN0RSxPQUFPLEVBQUUsaUJBQWlCLEVBQUUsTUFBTSx5QkFBeUIsQ0FBQztBQUk1RCw0RkFBNEY7QUFDNUYsTUFBTSxVQUFVLGtCQUFrQixDQUEwQixHQUFxQixFQUFFLFVBQWE7SUFDOUYsTUFBTSxPQUFPLEdBQUcsTUFBTSxDQUFDLE1BQU0sQ0FBQyxVQUFVLENBQU0sQ0FBQztJQUMvQyxNQUFNLEtBQUssR0FBRyxJQUFJLEdBQUcsQ0FBQztRQUNwQix5QkFBeUI7UUFDekIsMkJBQTJCO1FBQzNCLDRCQUE0QjtRQUM1QixnQkFBZ0I7UUFDaEIscUJBQXFCO1FBQ3JCLHVCQUF1QjtRQUN2QixTQUFTO1FBQ1Qsc0JBQXNCO1FBQ3RCLFFBQVE7UUFDUixvQkFBb0I7S0FDckIsQ0FBQyxDQUFDO0lBQ0gsS0FBSyxNQUFNLElBQUksSUFBSSxpQkFBaUIsQ0FBQyxNQUFNLENBQUMsSUFBSSxDQUFDLEVBQUUsQ0FBQyxJQUFJLEtBQUssTUFBTSxDQUFDLEVBQUUsQ0FBQztRQUNyRSxNQUFNLE1BQU0sR0FBRyxPQUFPLENBQUMsR0FBRyxDQUFDLFVBQVUsRUFBRSxJQUFJLENBQUMsQ0FBQztRQUM3QyxJQUFJLElBQUksS0FBSyxnQkFBZ0IsRUFBRSxDQUFDO1lBQzlCLDJFQUEyRTtZQUMzRSwyRUFBMkU7WUFDM0UsT0FBTyxDQUFDLEdBQUcsQ0FBQyxPQUFPLEVBQUUsSUFBSSxFQUFFLENBQUMsR0FBRyxJQUFlLEVBQUUsRUFBRTtnQkFDaEQsTUFBTSxNQUFNLEdBQUcsSUFBSSxXQUFXLEVBQUUsQ0FBQztnQkFDakMsS0FBSyxvQkFBb0IsQ0FBQyxHQUFHLEVBQUUsS0FBSyxJQUFJLEVBQUU7b0JBQ3hDLE1BQU0sUUFBUSxDQUFDLE9BQU8sQ0FBQyxLQUFLLENBQUMsTUFBTSxFQUFFLFVBQVUsRUFBRSxJQUFJLENBQUMsRUFBRSxNQUFNLENBQUMsQ0FBQztnQkFDbEUsQ0FBQyxDQUFDLENBQUMsS0FBSyxDQUFDLEtBQUssQ0FBQyxFQUFFLENBQ2YsTUFBTSxDQUFDLE9BQU8sQ0FDWixLQUFLLFlBQVksZ0JBQWdCO29CQUMvQixDQUFDLENBQUMsS0FBSztvQkFDUCxDQUFDLENBQUMsSUFBSSxnQkFBZ0IsQ0FDbEIsY0FBYyxFQUNkLCtFQUErRSxDQUNoRixDQUNOLENBQ0YsQ0FBQztnQkFDRixPQUFPLE1BQU0sQ0FBQztZQUNoQixDQUFDLENBQUMsQ0FBQztZQUNILFNBQVM7UUFDWCxDQUFDO1FBQ0QsNEVBQTRFO1FBQzVFLDJFQUEyRTtRQUMzRSxJQUFJLElBQUksS0FBSyxpQkFBaUIsSUFBSSxJQUFJLEtBQUssa0JBQWtCO1lBQzNELE9BQU8sQ0FBQyxHQUFHLENBQUMsT0FBTyxFQUFFLElBQUksRUFBRSxDQUFDLEdBQUcsSUFBZSxFQUFFLEVBQUUsQ0FDaEQsb0JBQW9CLENBQUMsR0FBRyxFQUFFLEdBQUcsRUFBRSxDQUFDLE9BQU8sQ0FBQyxLQUFLLENBQUMsTUFBTSxFQUFFLFVBQVUsRUFBRSxJQUFJLENBQUMsQ0FBQyxDQUFDLEtBQUssQ0FBQyxDQUFDLEtBQWMsRUFBRSxFQUFFO2dCQUNoRyxJQUFJLEtBQUssWUFBWSxnQkFBZ0IsSUFBSSxLQUFLLFlBQVksNEJBQTRCLElBQUksS0FBSyxZQUFZLGlCQUFpQjtvQkFBRSxNQUFNLEtBQUssQ0FBQztnQkFDMUksSUFBSSxLQUFLLENBQUMsR0FBRyxDQUFDLElBQUksQ0FBQztvQkFDakIsTUFBTSxJQUFJLGdCQUFnQixDQUN4QixjQUFjLEVBQ2QsNkVBQTZFLENBQzlFLENBQUM7Z0JBQ0osTUFBTSxJQUFJLGdCQUFnQixDQUN4QixpQkFBaUIsRUFDakIsMkZBQTJGLENBQzVGLENBQUM7WUFDSixDQUFDLENBQUMsQ0FDSCxDQUFDO0lBQ04sQ0FBQztJQUNELE9BQU8sT0FBTyxDQUFDO0FBQ2pCLENBQUMiLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBQYXNzVGhyb3VnaCB9IGZyb20gJ25vZGU6c3RyZWFtJztcbmltcG9ydCB7IHBpcGVsaW5lIH0gZnJvbSAnbm9kZTpzdHJlYW0vcHJvbWlzZXMnO1xuaW1wb3J0IHsgUGVyc2lzdGVuY2VFcnJvciwgcGVyc2lzdGVuY2VPcGVyYXRpb24sIFJCVmFsaWRhdGlvbkVycm9yIH0gZnJvbSAnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZS9leHRlbnNpb25zL3N0b3JhZ2UnO1xuaW1wb3J0IHsgUmVjb3JkU2NoZW1hUGVyc2lzdGVuY2VFcnJvciB9IGZyb20gJy4vcmVjb3JkU2NoZW1hQ29kZWMuanMnO1xuaW1wb3J0IHsgc3RvcmFnZU9wZXJhdGlvbnMgfSBmcm9tICcuL1N0b3JhZ2VQZXJzaXN0ZW5jZS5qcyc7XG5pbXBvcnQgeyBQcmlzbWFTdG9yYWdlIH0gZnJvbSAnLi9TdG9yYWdlUHJvdG9jb2wuanMnO1xuXG5pbXBvcnQgdHlwZSB7IFBlcnNpc3RlbmNlT3duZXIgfSBmcm9tICdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlL2V4dGVuc2lvbnMvc3RvcmFnZSc7XG4vKiogQXBwbHkgdGhlIGRlcGxveWVkIGxpZmVjeWNsZSBhbmQgc2FmZS1lcnJvciBib3VuZGFyeSB0byB0aGUgY29uY3JldGUgb3duZXIuIEBpbnRlcm5hbCAqL1xuZXhwb3J0IGZ1bmN0aW9uIGd1YXJkUHJpc21hU3RvcmFnZTxUIGV4dGVuZHMgUHJpc21hU3RvcmFnZT4oYXBwOiBQZXJzaXN0ZW5jZU93bmVyLCByZXBvc2l0b3J5OiBUKTogVCB7XG4gIGNvbnN0IGd1YXJkZWQgPSBPYmplY3QuY3JlYXRlKHJlcG9zaXRvcnkpIGFzIFQ7XG4gIGNvbnN0IHJlYWRzID0gbmV3IFNldChbXG4gICAgJ2dldFJlY29yZFNjaGVtYUFydGlmYWN0JyxcbiAgICAnbGlzdFJlY29yZFNjaGVtYUFydGlmYWN0cycsXG4gICAgJ2xpc3RSZWNvcmRTY2hlbWFSZWZlcmVuY2VzJyxcbiAgICAnZ2V0UmVjb3JkQXVkaXQnLFxuICAgICdnZXRJbnRlZ3JhdGlvbkF1ZGl0JyxcbiAgICAnY291bnRJbnRlZ3JhdGlvbkF1ZGl0JyxcbiAgICAnZ2V0TWV0YScsXG4gICAgJ2dldERlbGV0ZWRSZWNvcmRNZXRhJyxcbiAgICAnZXhpc3RzJyxcbiAgICAnZmluZEhhcnZlc3RSZWNvcmRzJyxcbiAgXSk7XG4gIGZvciAoY29uc3QgbmFtZSBvZiBzdG9yYWdlT3BlcmF0aW9ucy5maWx0ZXIobmFtZSA9PiBuYW1lICE9PSAnaW5pdCcpKSB7XG4gICAgY29uc3QgbWV0aG9kID0gUmVmbGVjdC5nZXQocmVwb3NpdG9yeSwgbmFtZSk7XG4gICAgaWYgKG5hbWUgPT09ICdleHBvcnRBbGxQbGFucycpIHtcbiAgICAgIC8vIEtlZXAgdGhlIHN5bmNocm9ub3VzIFJlYWRhYmxlIGNvbnRyYWN0IGFuZCBvd24gcGFnZWQgSU8gdW50aWwgdGhlIGV4cG9ydFxuICAgICAgLy8gZW5kcyBvciBpcyBkZXN0cm95ZWQuIFJldHVybmluZyB0aGUgYWRtaXNzaW9uIHByb21pc2UgYnJlYWtzIHBpcGVsaW5lKCkuXG4gICAgICBSZWZsZWN0LnNldChndWFyZGVkLCBuYW1lLCAoLi4uYXJnczogdW5rbm93bltdKSA9PiB7XG4gICAgICAgIGNvbnN0IG91dHB1dCA9IG5ldyBQYXNzVGhyb3VnaCgpO1xuICAgICAgICB2b2lkIHBlcnNpc3RlbmNlT3BlcmF0aW9uKGFwcCwgYXN5bmMgKCkgPT4ge1xuICAgICAgICAgIGF3YWl0IHBpcGVsaW5lKFJlZmxlY3QuYXBwbHkobWV0aG9kLCByZXBvc2l0b3J5LCBhcmdzKSwgb3V0cHV0KTtcbiAgICAgICAgfSkuY2F0Y2goZXJyb3IgPT5cbiAgICAgICAgICBvdXRwdXQuZGVzdHJveShcbiAgICAgICAgICAgIGVycm9yIGluc3RhbmNlb2YgUGVyc2lzdGVuY2VFcnJvclxuICAgICAgICAgICAgICA/IGVycm9yXG4gICAgICAgICAgICAgIDogbmV3IFBlcnNpc3RlbmNlRXJyb3IoXG4gICAgICAgICAgICAgICAgICAnc3RvcmFnZS1yZWFkJyxcbiAgICAgICAgICAgICAgICAgICdTdG9yYWdlIGV4cG9ydCBpcyB1bmF2YWlsYWJsZS4gUmV2aWV3IGRhdGFzdG9yZSBjb25uZWN0aXZpdHkgYW5kIHBlcm1pc3Npb25zLidcbiAgICAgICAgICAgICAgICApXG4gICAgICAgICAgKVxuICAgICAgICApO1xuICAgICAgICByZXR1cm4gb3V0cHV0O1xuICAgICAgfSk7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgLy8gdXBkYXRlRGF0YXN0cmVhbSByZW1haW5zIGEgc3luY2hyb25vdXMgT2JzZXJ2YWJsZSBmYWN0b3J5OyBpdHMgc3Vic2NyaWJlZFxuICAgIC8vIGZvcm0gcmVhZHMgYW5kIGluZGl2aWR1YWwgYnl0ZSBvcGVyYXRpb25zIGFscmVhZHkgaGF2ZSB0aGVpciBvd24gb3duZXJzLlxuICAgIGlmIChuYW1lICE9PSAnZ2V0Q2FwYWJpbGl0aWVzJyAmJiBuYW1lICE9PSAndXBkYXRlRGF0YXN0cmVhbScpXG4gICAgICBSZWZsZWN0LnNldChndWFyZGVkLCBuYW1lLCAoLi4uYXJnczogdW5rbm93bltdKSA9PlxuICAgICAgICBwZXJzaXN0ZW5jZU9wZXJhdGlvbihhcHAsICgpID0+IFJlZmxlY3QuYXBwbHkobWV0aG9kLCByZXBvc2l0b3J5LCBhcmdzKSkuY2F0Y2goKGVycm9yOiB1bmtub3duKSA9PiB7XG4gICAgICAgICAgaWYgKGVycm9yIGluc3RhbmNlb2YgUGVyc2lzdGVuY2VFcnJvciB8fCBlcnJvciBpbnN0YW5jZW9mIFJlY29yZFNjaGVtYVBlcnNpc3RlbmNlRXJyb3IgfHwgZXJyb3IgaW5zdGFuY2VvZiBSQlZhbGlkYXRpb25FcnJvcikgdGhyb3cgZXJyb3I7XG4gICAgICAgICAgaWYgKHJlYWRzLmhhcyhuYW1lKSlcbiAgICAgICAgICAgIHRocm93IG5ldyBQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICAgICAgICAnc3RvcmFnZS1yZWFkJyxcbiAgICAgICAgICAgICAgJ1N0b3JhZ2UgcmVhZCBpcyB1bmF2YWlsYWJsZS4gUmV2aWV3IGRhdGFzdG9yZSBjb25uZWN0aXZpdHkgYW5kIHBlcm1pc3Npb25zLidcbiAgICAgICAgICAgICk7XG4gICAgICAgICAgdGhyb3cgbmV3IFBlcnNpc3RlbmNlRXJyb3IoXG4gICAgICAgICAgICAnc3RvcmFnZS11bmtub3duJyxcbiAgICAgICAgICAgICdTdG9yYWdlIG9wZXJhdGlvbiBmYWlsZWQuIEEgZGlzcGF0Y2hlZCB3cml0ZSBtYXkgaGF2ZSBhcHBsaWVkOyByZWNvbmNpbGUgYmVmb3JlIHJldHJ5aW5nLidcbiAgICAgICAgICApO1xuICAgICAgICB9KVxuICAgICAgKTtcbiAgfVxuICByZXR1cm4gZ3VhcmRlZDtcbn1cbiJdfQ==
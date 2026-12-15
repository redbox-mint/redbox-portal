import assert from 'node:assert/strict';
import { storageIndexes } from '../../src/persistence/preflight.js';
describe('configured storage index descriptors', () => {
    for (const field of ['indices', 'deletedRecordIndices', 'recordIdentityIndices']) {
        for (const ttl of [0, 60]) {
            it(`preserves native options in ${field} with TTL ${ttl}`, () => {
                const native = {
                    key: { expires: 1 },
                    name: 'institution-expiry',
                    expireAfterSeconds: ttl,
                    hidden: true,
                    sparse: true,
                    unique: true,
                    collation: { locale: 'en', strength: 2, numericOrdering: true },
                };
                const app = { config: { storage: { mongodb: { [field]: [native] } } } };
                const descriptor = storageIndexes(app).find(index => index.name === native.name);
                assert.deepEqual(descriptor, {
                    datastore: 'redboxStorage',
                    collection: {
                        indices: 'record',
                        deletedRecordIndices: 'deletedrecord',
                        recordIdentityIndices: 'recordidentity',
                    }[field],
                    name: native.name,
                    keys: native.key,
                    expireAfterSeconds: ttl,
                    hidden: true,
                    sparse: true,
                    unique: true,
                    collation: native.collation,
                });
            });
        }
    }
    it('retains partial filters and explicit false options', () => {
        const native = {
            key: { expires: 1 },
            name: 'filtered-expiry',
            hidden: false,
            unique: false,
            sparse: false,
            partialFilterExpression: { active: true },
        };
        const app = { config: { storage: { mongodb: { indices: [native] } } } };
        assert.deepEqual(storageIndexes(app).find(index => index.name === native.name), {
            datastore: 'redboxStorage',
            collection: 'record',
            name: native.name,
            keys: native.key,
            hidden: false,
            unique: false,
            sparse: false,
            partialFilter: native.partialFilterExpression,
        });
    });
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoicGVyc2lzdGVuY2UtaW5kZXgtb3B0aW9ucy50ZXN0LmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vLi4vdGVzdC91bml0L3BlcnNpc3RlbmNlLWluZGV4LW9wdGlvbnMudGVzdC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFDQSxPQUFPLE1BQU0sTUFBTSxvQkFBb0IsQ0FBQztBQUN4QyxPQUFPLEVBQUUsY0FBYyxFQUFFLE1BQU0sb0NBQW9DLENBQUM7QUFFcEUsUUFBUSxDQUFDLHNDQUFzQyxFQUFFLEdBQUcsRUFBRTtJQUNwRCxLQUFLLE1BQU0sS0FBSyxJQUFJLENBQUMsU0FBUyxFQUFFLHNCQUFzQixFQUFFLHVCQUF1QixDQUFDLEVBQUUsQ0FBQztRQUNqRixLQUFLLE1BQU0sR0FBRyxJQUFJLENBQUMsQ0FBQyxFQUFFLEVBQUUsQ0FBQyxFQUFFLENBQUM7WUFDMUIsRUFBRSxDQUFDLCtCQUErQixLQUFLLGFBQWEsR0FBRyxFQUFFLEVBQUUsR0FBRyxFQUFFO2dCQUM5RCxNQUFNLE1BQU0sR0FBRztvQkFDYixHQUFHLEVBQUUsRUFBRSxPQUFPLEVBQUUsQ0FBVSxFQUFFO29CQUM1QixJQUFJLEVBQUUsb0JBQW9CO29CQUMxQixrQkFBa0IsRUFBRSxHQUFHO29CQUN2QixNQUFNLEVBQUUsSUFBSTtvQkFDWixNQUFNLEVBQUUsSUFBSTtvQkFDWixNQUFNLEVBQUUsSUFBSTtvQkFDWixTQUFTLEVBQUUsRUFBRSxNQUFNLEVBQUUsSUFBSSxFQUFFLFFBQVEsRUFBRSxDQUFDLEVBQUUsZUFBZSxFQUFFLElBQUksRUFBRTtpQkFDaEUsQ0FBQztnQkFDRixNQUFNLEdBQUcsR0FBRyxFQUFFLE1BQU0sRUFBRSxFQUFFLE9BQU8sRUFBRSxFQUFFLE9BQU8sRUFBRSxFQUFFLENBQUMsS0FBSyxDQUFDLEVBQUUsQ0FBQyxNQUFNLENBQUMsRUFBRSxFQUFFLEVBQUUsRUFBaUMsQ0FBQztnQkFDdkcsTUFBTSxVQUFVLEdBQUcsY0FBYyxDQUFDLEdBQUcsQ0FBQyxDQUFDLElBQUksQ0FBQyxLQUFLLENBQUMsRUFBRSxDQUFDLEtBQUssQ0FBQyxJQUFJLEtBQUssTUFBTSxDQUFDLElBQUksQ0FBQyxDQUFDO2dCQUNqRixNQUFNLENBQUMsU0FBUyxDQUFDLFVBQVUsRUFBRTtvQkFDM0IsU0FBUyxFQUFFLGVBQWU7b0JBQzFCLFVBQVUsRUFBRTt3QkFDVixPQUFPLEVBQUUsUUFBUTt3QkFDakIsb0JBQW9CLEVBQUUsZUFBZTt3QkFDckMscUJBQXFCLEVBQUUsZ0JBQWdCO3FCQUN4QyxDQUFDLEtBQUssQ0FBQztvQkFDUixJQUFJLEVBQUUsTUFBTSxDQUFDLElBQUk7b0JBQ2pCLElBQUksRUFBRSxNQUFNLENBQUMsR0FBRztvQkFDaEIsa0JBQWtCLEVBQUUsR0FBRztvQkFDdkIsTUFBTSxFQUFFLElBQUk7b0JBQ1osTUFBTSxFQUFFLElBQUk7b0JBQ1osTUFBTSxFQUFFLElBQUk7b0JBQ1osU0FBUyxFQUFFLE1BQU0sQ0FBQyxTQUFTO2lCQUM1QixDQUFDLENBQUM7WUFDTCxDQUFDLENBQUMsQ0FBQztRQUNMLENBQUM7SUFDSCxDQUFDO0lBQ0QsRUFBRSxDQUFDLG9EQUFvRCxFQUFFLEdBQUcsRUFBRTtRQUM1RCxNQUFNLE1BQU0sR0FBRztZQUNiLEdBQUcsRUFBRSxFQUFFLE9BQU8sRUFBRSxDQUFVLEVBQUU7WUFDNUIsSUFBSSxFQUFFLGlCQUFpQjtZQUN2QixNQUFNLEVBQUUsS0FBSztZQUNiLE1BQU0sRUFBRSxLQUFLO1lBQ2IsTUFBTSxFQUFFLEtBQUs7WUFDYix1QkFBdUIsRUFBRSxFQUFFLE1BQU0sRUFBRSxJQUFJLEVBQUU7U0FDMUMsQ0FBQztRQUNGLE1BQU0sR0FBRyxHQUFHLEVBQUUsTUFBTSxFQUFFLEVBQUUsT0FBTyxFQUFFLEVBQUUsT0FBTyxFQUFFLEVBQUUsT0FBTyxFQUFFLENBQUMsTUFBTSxDQUFDLEVBQUUsRUFBRSxFQUFFLEVBQWlDLENBQUM7UUFDdkcsTUFBTSxDQUFDLFNBQVMsQ0FDZCxjQUFjLENBQUMsR0FBRyxDQUFDLENBQUMsSUFBSSxDQUFDLEtBQUssQ0FBQyxFQUFFLENBQUMsS0FBSyxDQUFDLElBQUksS0FBSyxNQUFNLENBQUMsSUFBSSxDQUFDLEVBQzdEO1lBQ0UsU0FBUyxFQUFFLGVBQWU7WUFDMUIsVUFBVSxFQUFFLFFBQVE7WUFDcEIsSUFBSSxFQUFFLE1BQU0sQ0FBQyxJQUFJO1lBQ2pCLElBQUksRUFBRSxNQUFNLENBQUMsR0FBRztZQUNoQixNQUFNLEVBQUUsS0FBSztZQUNiLE1BQU0sRUFBRSxLQUFLO1lBQ2IsTUFBTSxFQUFFLEtBQUs7WUFDYixhQUFhLEVBQUUsTUFBTSxDQUFDLHVCQUF1QjtTQUM5QyxDQUNGLENBQUM7SUFDSixDQUFDLENBQUMsQ0FBQztBQUNMLENBQUMsQ0FBQyxDQUFDIiwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHR5cGUgeyBQZXJzaXN0ZW5jZU93bmVyIH0gZnJvbSAnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZS9leHRlbnNpb25zL3N0b3JhZ2UnO1xuaW1wb3J0IGFzc2VydCBmcm9tICdub2RlOmFzc2VydC9zdHJpY3QnO1xuaW1wb3J0IHsgc3RvcmFnZUluZGV4ZXMgfSBmcm9tICcuLi8uLi9zcmMvcGVyc2lzdGVuY2UvcHJlZmxpZ2h0LmpzJztcblxuZGVzY3JpYmUoJ2NvbmZpZ3VyZWQgc3RvcmFnZSBpbmRleCBkZXNjcmlwdG9ycycsICgpID0+IHtcbiAgZm9yIChjb25zdCBmaWVsZCBvZiBbJ2luZGljZXMnLCAnZGVsZXRlZFJlY29yZEluZGljZXMnLCAncmVjb3JkSWRlbnRpdHlJbmRpY2VzJ10pIHtcbiAgICBmb3IgKGNvbnN0IHR0bCBvZiBbMCwgNjBdKSB7XG4gICAgICBpdChgcHJlc2VydmVzIG5hdGl2ZSBvcHRpb25zIGluICR7ZmllbGR9IHdpdGggVFRMICR7dHRsfWAsICgpID0+IHtcbiAgICAgICAgY29uc3QgbmF0aXZlID0ge1xuICAgICAgICAgIGtleTogeyBleHBpcmVzOiAxIGFzIGNvbnN0IH0sXG4gICAgICAgICAgbmFtZTogJ2luc3RpdHV0aW9uLWV4cGlyeScsXG4gICAgICAgICAgZXhwaXJlQWZ0ZXJTZWNvbmRzOiB0dGwsXG4gICAgICAgICAgaGlkZGVuOiB0cnVlLFxuICAgICAgICAgIHNwYXJzZTogdHJ1ZSxcbiAgICAgICAgICB1bmlxdWU6IHRydWUsXG4gICAgICAgICAgY29sbGF0aW9uOiB7IGxvY2FsZTogJ2VuJywgc3RyZW5ndGg6IDIsIG51bWVyaWNPcmRlcmluZzogdHJ1ZSB9LFxuICAgICAgICB9O1xuICAgICAgICBjb25zdCBhcHAgPSB7IGNvbmZpZzogeyBzdG9yYWdlOiB7IG1vbmdvZGI6IHsgW2ZpZWxkXTogW25hdGl2ZV0gfSB9IH0gfSBhcyB1bmtub3duIGFzIFBlcnNpc3RlbmNlT3duZXI7XG4gICAgICAgIGNvbnN0IGRlc2NyaXB0b3IgPSBzdG9yYWdlSW5kZXhlcyhhcHApLmZpbmQoaW5kZXggPT4gaW5kZXgubmFtZSA9PT0gbmF0aXZlLm5hbWUpO1xuICAgICAgICBhc3NlcnQuZGVlcEVxdWFsKGRlc2NyaXB0b3IsIHtcbiAgICAgICAgICBkYXRhc3RvcmU6ICdyZWRib3hTdG9yYWdlJyxcbiAgICAgICAgICBjb2xsZWN0aW9uOiB7XG4gICAgICAgICAgICBpbmRpY2VzOiAncmVjb3JkJyxcbiAgICAgICAgICAgIGRlbGV0ZWRSZWNvcmRJbmRpY2VzOiAnZGVsZXRlZHJlY29yZCcsXG4gICAgICAgICAgICByZWNvcmRJZGVudGl0eUluZGljZXM6ICdyZWNvcmRpZGVudGl0eScsXG4gICAgICAgICAgfVtmaWVsZF0sXG4gICAgICAgICAgbmFtZTogbmF0aXZlLm5hbWUsXG4gICAgICAgICAga2V5czogbmF0aXZlLmtleSxcbiAgICAgICAgICBleHBpcmVBZnRlclNlY29uZHM6IHR0bCxcbiAgICAgICAgICBoaWRkZW46IHRydWUsXG4gICAgICAgICAgc3BhcnNlOiB0cnVlLFxuICAgICAgICAgIHVuaXF1ZTogdHJ1ZSxcbiAgICAgICAgICBjb2xsYXRpb246IG5hdGl2ZS5jb2xsYXRpb24sXG4gICAgICAgIH0pO1xuICAgICAgfSk7XG4gICAgfVxuICB9XG4gIGl0KCdyZXRhaW5zIHBhcnRpYWwgZmlsdGVycyBhbmQgZXhwbGljaXQgZmFsc2Ugb3B0aW9ucycsICgpID0+IHtcbiAgICBjb25zdCBuYXRpdmUgPSB7XG4gICAgICBrZXk6IHsgZXhwaXJlczogMSBhcyBjb25zdCB9LFxuICAgICAgbmFtZTogJ2ZpbHRlcmVkLWV4cGlyeScsXG4gICAgICBoaWRkZW46IGZhbHNlLFxuICAgICAgdW5pcXVlOiBmYWxzZSxcbiAgICAgIHNwYXJzZTogZmFsc2UsXG4gICAgICBwYXJ0aWFsRmlsdGVyRXhwcmVzc2lvbjogeyBhY3RpdmU6IHRydWUgfSxcbiAgICB9O1xuICAgIGNvbnN0IGFwcCA9IHsgY29uZmlnOiB7IHN0b3JhZ2U6IHsgbW9uZ29kYjogeyBpbmRpY2VzOiBbbmF0aXZlXSB9IH0gfSB9IGFzIHVua25vd24gYXMgUGVyc2lzdGVuY2VPd25lcjtcbiAgICBhc3NlcnQuZGVlcEVxdWFsKFxuICAgICAgc3RvcmFnZUluZGV4ZXMoYXBwKS5maW5kKGluZGV4ID0+IGluZGV4Lm5hbWUgPT09IG5hdGl2ZS5uYW1lKSxcbiAgICAgIHtcbiAgICAgICAgZGF0YXN0b3JlOiAncmVkYm94U3RvcmFnZScsXG4gICAgICAgIGNvbGxlY3Rpb246ICdyZWNvcmQnLFxuICAgICAgICBuYW1lOiBuYXRpdmUubmFtZSxcbiAgICAgICAga2V5czogbmF0aXZlLmtleSxcbiAgICAgICAgaGlkZGVuOiBmYWxzZSxcbiAgICAgICAgdW5pcXVlOiBmYWxzZSxcbiAgICAgICAgc3BhcnNlOiBmYWxzZSxcbiAgICAgICAgcGFydGlhbEZpbHRlcjogbmF0aXZlLnBhcnRpYWxGaWx0ZXJFeHByZXNzaW9uLFxuICAgICAgfVxuICAgICk7XG4gIH0pO1xufSk7XG4iXX0=
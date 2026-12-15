export const storage = {
    serviceName: 'mongostorageservice',
    mongodb: {
        indices: [
            { key: { harvestId: 1 } },
            { key: { harvestId: 1, 'metaMetadata.brandId': 1, 'metaMetadata.type': 1 } },
            { key: { dateCreated: 1 } },
            { key: { dateCreated: -1 } },
            { key: { lastSaveDate: 1 } },
            { key: { lastSaveDate: -1 } },
            { key: { 'metaMetadata.brandId': 1 } },
            { key: { 'metaMetadata.type': 1 } },
            { key: { 'metaMetadata.createdOn': 1 } },
            { key: { 'metaMetadata.createdOn': -1 } },
            { key: { 'metaMetadata.lastSaveDate': 1 } },
            { key: { 'metaMetadata.lastSaveDate': -1 } },
            // Active create/restore classification relies on duplicate-key facts;
            // keep the required Mongo index explicit for readiness inspection
            // constraint. One single-field index serves both scan directions.
            { key: { redboxOid: 1 }, unique: true },
        ],
        // Every tombstone lookup starts from the OID, so it leads the compound
        // keys; the brand is a filter on the single document the OID selects. The
        // lifecycle key supports scanning for interrupted staged operations.
        deletedRecordIndices: [
            { key: { redboxOid: 1 }, unique: true },
            { key: { lifecycleState: 1, 'lifecycleOperation.requestId': 1 } },
            { key: { 'deletedRecordMetadata.metaMetadata.brandId': 1, redboxOid: 1 } },
            { key: { brandId: 1, redboxOid: 1 } },
        ],
        // A committed incarnation is intentionally never purged. The only safe
        // exception is an unused create reservation released after a certified
        // non-write and authoritative empty-state checks.
        recordIdentityIndices: [{ key: { redboxOid: 1 }, unique: true }],
    },
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoic3RvcmFnZS5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbIi4uLy4uLy4uL3NyYy9jb25maWcvc3RvcmFnZS50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxNQUFNLENBQUMsTUFBTSxPQUFPLEdBQUc7SUFDckIsV0FBVyxFQUFFLHFCQUFxQjtJQUNsQyxPQUFPLEVBQUU7UUFDUCxPQUFPLEVBQUU7WUFDUCxFQUFFLEdBQUcsRUFBRSxFQUFFLFNBQVMsRUFBRSxDQUFDLEVBQUUsRUFBRTtZQUN6QixFQUFFLEdBQUcsRUFBRSxFQUFFLFNBQVMsRUFBRSxDQUFDLEVBQUUsc0JBQXNCLEVBQUUsQ0FBQyxFQUFFLG1CQUFtQixFQUFFLENBQUMsRUFBRSxFQUFFO1lBQzVFLEVBQUUsR0FBRyxFQUFFLEVBQUUsV0FBVyxFQUFFLENBQUMsRUFBRSxFQUFFO1lBQzNCLEVBQUUsR0FBRyxFQUFFLEVBQUUsV0FBVyxFQUFFLENBQUMsQ0FBQyxFQUFFLEVBQUU7WUFDNUIsRUFBRSxHQUFHLEVBQUUsRUFBRSxZQUFZLEVBQUUsQ0FBQyxFQUFFLEVBQUU7WUFDNUIsRUFBRSxHQUFHLEVBQUUsRUFBRSxZQUFZLEVBQUUsQ0FBQyxDQUFDLEVBQUUsRUFBRTtZQUM3QixFQUFFLEdBQUcsRUFBRSxFQUFFLHNCQUFzQixFQUFFLENBQUMsRUFBRSxFQUFFO1lBQ3RDLEVBQUUsR0FBRyxFQUFFLEVBQUUsbUJBQW1CLEVBQUUsQ0FBQyxFQUFFLEVBQUU7WUFDbkMsRUFBRSxHQUFHLEVBQUUsRUFBRSx3QkFBd0IsRUFBRSxDQUFDLEVBQUUsRUFBRTtZQUN4QyxFQUFFLEdBQUcsRUFBRSxFQUFFLHdCQUF3QixFQUFFLENBQUMsQ0FBQyxFQUFFLEVBQUU7WUFDekMsRUFBRSxHQUFHLEVBQUUsRUFBRSwyQkFBMkIsRUFBRSxDQUFDLEVBQUUsRUFBRTtZQUMzQyxFQUFFLEdBQUcsRUFBRSxFQUFFLDJCQUEyQixFQUFFLENBQUMsQ0FBQyxFQUFFLEVBQUU7WUFDNUMsc0VBQXNFO1lBQ3RFLGtFQUFrRTtZQUNsRSxrRUFBa0U7WUFDbEUsRUFBRSxHQUFHLEVBQUUsRUFBRSxTQUFTLEVBQUUsQ0FBQyxFQUFFLEVBQUUsTUFBTSxFQUFFLElBQUksRUFBRTtTQUN4QztRQUNELHVFQUF1RTtRQUN2RSwwRUFBMEU7UUFDMUUscUVBQXFFO1FBQ3JFLG9CQUFvQixFQUFFO1lBQ3BCLEVBQUUsR0FBRyxFQUFFLEVBQUUsU0FBUyxFQUFFLENBQUMsRUFBRSxFQUFFLE1BQU0sRUFBRSxJQUFJLEVBQUU7WUFDdkMsRUFBRSxHQUFHLEVBQUUsRUFBRSxjQUFjLEVBQUUsQ0FBQyxFQUFFLDhCQUE4QixFQUFFLENBQUMsRUFBRSxFQUFFO1lBQ2pFLEVBQUUsR0FBRyxFQUFFLEVBQUUsNENBQTRDLEVBQUUsQ0FBQyxFQUFFLFNBQVMsRUFBRSxDQUFDLEVBQUUsRUFBRTtZQUMxRSxFQUFFLEdBQUcsRUFBRSxFQUFFLE9BQU8sRUFBRSxDQUFDLEVBQUUsU0FBUyxFQUFFLENBQUMsRUFBRSxFQUFFO1NBQ3RDO1FBQ0QsdUVBQXVFO1FBQ3ZFLHVFQUF1RTtRQUN2RSxrREFBa0Q7UUFDbEQscUJBQXFCLEVBQUUsQ0FBQyxFQUFFLEdBQUcsRUFBRSxFQUFFLFNBQVMsRUFBRSxDQUFDLEVBQUUsRUFBRSxNQUFNLEVBQUUsSUFBSSxFQUFFLENBQUM7S0FDakU7Q0FDRixDQUFDIiwic291cmNlc0NvbnRlbnQiOlsiZXhwb3J0IGNvbnN0IHN0b3JhZ2UgPSB7XG4gIHNlcnZpY2VOYW1lOiAnbW9uZ29zdG9yYWdlc2VydmljZScsXG4gIG1vbmdvZGI6IHtcbiAgICBpbmRpY2VzOiBbXG4gICAgICB7IGtleTogeyBoYXJ2ZXN0SWQ6IDEgfSB9LFxuICAgICAgeyBrZXk6IHsgaGFydmVzdElkOiAxLCAnbWV0YU1ldGFkYXRhLmJyYW5kSWQnOiAxLCAnbWV0YU1ldGFkYXRhLnR5cGUnOiAxIH0gfSxcbiAgICAgIHsga2V5OiB7IGRhdGVDcmVhdGVkOiAxIH0gfSxcbiAgICAgIHsga2V5OiB7IGRhdGVDcmVhdGVkOiAtMSB9IH0sXG4gICAgICB7IGtleTogeyBsYXN0U2F2ZURhdGU6IDEgfSB9LFxuICAgICAgeyBrZXk6IHsgbGFzdFNhdmVEYXRlOiAtMSB9IH0sXG4gICAgICB7IGtleTogeyAnbWV0YU1ldGFkYXRhLmJyYW5kSWQnOiAxIH0gfSxcbiAgICAgIHsga2V5OiB7ICdtZXRhTWV0YWRhdGEudHlwZSc6IDEgfSB9LFxuICAgICAgeyBrZXk6IHsgJ21ldGFNZXRhZGF0YS5jcmVhdGVkT24nOiAxIH0gfSxcbiAgICAgIHsga2V5OiB7ICdtZXRhTWV0YWRhdGEuY3JlYXRlZE9uJzogLTEgfSB9LFxuICAgICAgeyBrZXk6IHsgJ21ldGFNZXRhZGF0YS5sYXN0U2F2ZURhdGUnOiAxIH0gfSxcbiAgICAgIHsga2V5OiB7ICdtZXRhTWV0YWRhdGEubGFzdFNhdmVEYXRlJzogLTEgfSB9LFxuICAgICAgLy8gQWN0aXZlIGNyZWF0ZS9yZXN0b3JlIGNsYXNzaWZpY2F0aW9uIHJlbGllcyBvbiBkdXBsaWNhdGUta2V5IGZhY3RzO1xuICAgICAgLy8ga2VlcCB0aGUgcmVxdWlyZWQgTW9uZ28gaW5kZXggZXhwbGljaXQgZm9yIHJlYWRpbmVzcyBpbnNwZWN0aW9uXG4gICAgICAvLyBjb25zdHJhaW50LiBPbmUgc2luZ2xlLWZpZWxkIGluZGV4IHNlcnZlcyBib3RoIHNjYW4gZGlyZWN0aW9ucy5cbiAgICAgIHsga2V5OiB7IHJlZGJveE9pZDogMSB9LCB1bmlxdWU6IHRydWUgfSxcbiAgICBdLFxuICAgIC8vIEV2ZXJ5IHRvbWJzdG9uZSBsb29rdXAgc3RhcnRzIGZyb20gdGhlIE9JRCwgc28gaXQgbGVhZHMgdGhlIGNvbXBvdW5kXG4gICAgLy8ga2V5czsgdGhlIGJyYW5kIGlzIGEgZmlsdGVyIG9uIHRoZSBzaW5nbGUgZG9jdW1lbnQgdGhlIE9JRCBzZWxlY3RzLiBUaGVcbiAgICAvLyBsaWZlY3ljbGUga2V5IHN1cHBvcnRzIHNjYW5uaW5nIGZvciBpbnRlcnJ1cHRlZCBzdGFnZWQgb3BlcmF0aW9ucy5cbiAgICBkZWxldGVkUmVjb3JkSW5kaWNlczogW1xuICAgICAgeyBrZXk6IHsgcmVkYm94T2lkOiAxIH0sIHVuaXF1ZTogdHJ1ZSB9LFxuICAgICAgeyBrZXk6IHsgbGlmZWN5Y2xlU3RhdGU6IDEsICdsaWZlY3ljbGVPcGVyYXRpb24ucmVxdWVzdElkJzogMSB9IH0sXG4gICAgICB7IGtleTogeyAnZGVsZXRlZFJlY29yZE1ldGFkYXRhLm1ldGFNZXRhZGF0YS5icmFuZElkJzogMSwgcmVkYm94T2lkOiAxIH0gfSxcbiAgICAgIHsga2V5OiB7IGJyYW5kSWQ6IDEsIHJlZGJveE9pZDogMSB9IH0sXG4gICAgXSxcbiAgICAvLyBBIGNvbW1pdHRlZCBpbmNhcm5hdGlvbiBpcyBpbnRlbnRpb25hbGx5IG5ldmVyIHB1cmdlZC4gVGhlIG9ubHkgc2FmZVxuICAgIC8vIGV4Y2VwdGlvbiBpcyBhbiB1bnVzZWQgY3JlYXRlIHJlc2VydmF0aW9uIHJlbGVhc2VkIGFmdGVyIGEgY2VydGlmaWVkXG4gICAgLy8gbm9uLXdyaXRlIGFuZCBhdXRob3JpdGF0aXZlIGVtcHR5LXN0YXRlIGNoZWNrcy5cbiAgICByZWNvcmRJZGVudGl0eUluZGljZXM6IFt7IGtleTogeyByZWRib3hPaWQ6IDEgfSwgdW5pcXVlOiB0cnVlIH1dLFxuICB9LFxufTtcbiJdfQ==
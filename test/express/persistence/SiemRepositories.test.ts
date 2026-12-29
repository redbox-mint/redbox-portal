import type { Services as BrandingTypes } from '@researchdatabox/redbox-core/dist/branding/Branding';
import type { PersistenceOwner } from '@researchdatabox/redbox-core/dist/persistence/owner';
import { mongoDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getSiemRepository } from '@researchdatabox/redbox-core/dist/persistence/runtime';

interface BoundServices {
  BrandingService: BrandingTypes.Branding;
}
const { current, service } = require('../../helpers/portalFixture.cjs') as {
  current(): { owner: PersistenceOwner };
  service<K extends keyof BoundServices>(name: K): BoundServices[K];
};

describe('Selected SIEM persistence in the stock application',()=>{
 it('uses the selected owner for raw-compatible capture, history and fenced delivery',async()=>{
  const repo=getSiemRepository(current().owner);const eventId=`stock-${randomUUID()}`;const brandId=String(service('BrandingService').getDefault().id);
  const manager = await mongoDatabase(current().owner, 'mongodb');
  try{
   await repo.capture({eventId,brandId,eventType:'test',category:'authentication',severity:'info',occurredAt:new Date().toISOString(),source:'stock',deliveryState:'pending',payload:{safe:true}});
   const event=await repo.findEvent(eventId,brandId);assert(event);assert.equal(Reflect.get(event,'_id'),undefined);
   const raw=await manager.collection('securityevent').findOne({eventId});assert(raw);assert.equal(raw._id.toHexString(),event.id);assert.equal(typeof raw.brandId,'string');assert.equal(raw.actor,null);
   const claims=await Promise.all([repo.claimDelivery(event,30000),repo.claimDelivery(event,30000)]);assert.equal(claims.filter(Boolean).length,1);
   const owned=claims.find(Boolean)!;assert.equal(await repo.saveDelivery(owned,{deliveryState:'delivered',leaseToken:null,leaseExpiresAt:null}),true);assert.equal(await repo.saveDelivery(owned,{deliveryState:'failed'}),false);
   await repo.appendAttempt({eventId,brandId,destinationId:'stock',adapterType:'otel-otlp-logs',attemptNumber:1,status:'success',startedAt:new Date().toISOString()});assert.equal(await repo.countAttempts({eventId,brandId}),1);
  }finally{await manager.collection('siemdeliveryattempt').deleteMany({eventId});await manager.collection('securityevent').deleteMany({eventId});}
 });
});

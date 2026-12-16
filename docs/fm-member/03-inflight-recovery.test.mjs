import test from 'node:test';
import assert from 'node:assert/strict';
import {base, fixture, row} from './welcome-fixture.mjs';
import {simulateEnrollment} from './enrollment.mjs';
import {prepareHistory} from './order-history.mjs';
import {prepareMemberBenefits} from './member-benefits.mjs';

// Keep the old login unchanged. Only the authoritative synthetic ledger moves.
function scenario() {
  const x = fixture([row('shopify'), row('line')]);
  const {shop, member} = base;
  const event = {shop, member, reason:'earn', verified:true, occurredAt:4};
  const points = {shop, member, revision:'p1', complete:true, verified:true,
    errorFree:true, expiresAt:25, closing:{shopping:31, refill:8}, events:[
      {...event, key:'purchase', ledger:'shopping', channel:'line', origin:'order', points:31},
      {...event, key:'first', ledger:'refill', channel:'refill', origin:'visit-1', store:'a', pet:'one', points:3},
      {...event, key:'second', ledger:'refill', channel:'refill', origin:'visit-2', store:'b', pet:'two', points:5},
    ]};
  x.source.pointRevision = () => points.revision;
  x.source.readPoints = async () => points;
  return Object.assign(x, {points});
}

function freshLogin(x, subject) {
  const session = {...x.session, subject, generation:'3', session:'new-session', issuedAt:13};
  const flow = simulateEnrollment(base.shop, x.ledger);
  const result = flow.advance(flow.begin(session), {session:session.session, subject, now:14,
    lookup:{...base, generation:'3', kind:'mapped', complete:true, linkedSubject:subject},
    line:session});
  assert.equal(result.kind, 'return');
  return {...x.source, current:() => session, intent:{...session}, result, now:() => 14};
}

const views = [
  {name:'orders', prepare:prepareHistory, adapter:'read', hidden:null,
    visible:rows => assert.deepEqual(rows.map(r => r.origin).sort(), ['line','shopify'])},
  {name:'points', prepare:prepareMemberBenefits, adapter:'readPoints',
    hidden:{type:'text', text:'暫時無法查詢會員權益，請稍後再試。'},
    visible:card => assert.match(JSON.stringify(card), /購物點數.*31 點.*換罐點數.*8 點/)},
];

for (const {name, prepare, adapter, hidden, visible} of views) {
  for (const target of [base.subject, 'other-line']) {
    const mode = target === base.subject ? 'restore same subject' : 'bind another subject';
    test(name + ' / ' + mode + ' during read, before release and on replay', {timeout:3000}, async () => {
      const x = scenario();
      const before = structuredClone([x.rows, x.points]);
      const ready = await prepare(x.source);
      const original = ready();
      visible(original);

      // Hold the response after loading the batch, without changing its revision.
      const entered = Promise.withResolvers(), resume = Promise.withResolvers();
      let reads = 0;
      const delayed = {...x.source, [adapter]:async owner => {
        reads++;
        const batch = await x.source[adapter](owner);
        entered.resolve();
        if (reads === 1) await resume.promise;
        return batch;
      }};
      const pending = prepare(delayed);
      await entered.promise;
      const revoke = {...base, action:'revoke', target:null, ownerVerified:true,
        nonce:'revoke', issuedAt:10, expiresAt:30};
      const restore = {...revoke, generation:'2', subject:null, action:'link',
        target, verifiedLine:target, nonce:'restore', issuedAt:12};
      const apply = (proof, at) => { x.time = at; return x.ledger.apply(proof, at); };
      assert.equal(apply(revoke, 10), 'applied');
      assert.deepEqual((await prepare(delayed))(), hidden);
      assert.equal(apply({...restore, ownerVerified:false}, 12), 'deny');
      assert.equal(apply(restore, 12), 'applied');
      assert.equal(apply(revoke, 13), 'duplicate');
      assert.equal(apply(restore, 13), 'duplicate');
      assert.equal(apply({...restore, target:'third', verifiedLine:'third'}, 13), 'conflict');
      assert.deepEqual(x.ledger.audit().map(e => [e.action,e.before,e.after]),
        [['revoke','1','2'], ['link','2','3']]);

      x.time = 14;
      const current = freshLogin(x, target);
      assert.deepEqual((await prepare({...current, current:() => ({...current.current(), verified:false})}))(), hidden);
      assert.deepEqual((await prepare(current))(), original);
      resume.resolve();
      const late = await pending;
      for (const release of [late, ready, await prepare(delayed)]) {
        assert.deepEqual(release(), hidden);
        assert.deepEqual(release(), hidden);
      }
      assert.equal(reads, 1, 'stale attempts must stop before the protected read');
      assert.deepEqual([x.rows, x.points], before);
    });
  }
}

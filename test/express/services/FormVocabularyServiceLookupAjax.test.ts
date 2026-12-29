export {};
const { current, service } = require('../../helpers/portalFixture.cjs');
const cleanup: Array<() => Promise<unknown>> = [];
async function release(tasks = cleanup.splice(0).reverse()) {
  const errors: unknown[] = [];
  for (const task of tasks) {
    try { await task(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'Vocabulary fixture cleanup failed');
}
import { csrf as csrfToken } from '../../helpers/csrf';
function ownSession(agent: supertest.Agent, branding = 'default') {
  cleanup.push(async () => {
    const token = await csrfToken(agent);
    await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).expect(302);
  });
}

import supertest from "supertest";
import sinon from "sinon";

describe("Form vocabulary service lookup AJAX routes", function () {
  after(async () => { await release(); });
  this.timeout(30_000);

  let agent: supertest.Agent;
  let lookupStub: sinon.SinonStub | undefined;

  afterEach(function () {
    lookupStub?.restore();
    lookupStub = undefined;
  });

  before(async function () {
    const app = current().server;
    agent = supertest.agent(app);

    const loginCsrf = await csrfToken(agent);
    await agent
      .post("/user/login_local")
      .set('X-CSRF-Token', loginCsrf)
      .set("X-Source", "jsclient")
      .send({
        username: "admin",
        password: "rbadmin",
        branding: "default",
        portal: "rdmp"
      })
      .expect(200);
    ownSession(agent);
  });

  it("returns service-backed typeahead results", async function () {
    lookupStub = sinon.stub(service('DoiService'), "lookupDataciteDois").resolves({
      data: [
        {
          label: "DataCite Metadata Schema Documentation (10.5438/0014) - DataCite, 2017",
          value: "10.5438/0014",
          sourceType: "service",
          raw: {
            id: "10.5438/0014",
            attributes: {
              doi: "10.5438/0014"
            }
          }
        }
      ],
      meta: {
        total: 1,
        start: 0,
        rows: 10,
        source: "datacite"
      }
    });

    const response = await agent
      .post("/default/rdmp/service/vocab/dataciteDois")
      .set('X-CSRF-Token', await csrfToken(agent))
      .set("X-Source", "jsclient")
      .set("X-ReDBox-Api-Version", "2.0")
      .send({
        search: "10.5438/0014",
        start: 0,
        rows: 10
      })
      .expect(200);

    expect(lookupStub.calledOnce).to.equal(true);
    expect(lookupStub.firstCall.args[0]).to.include({
      serviceId: "dataciteDois",
      search: "10.5438/0014",
      start: 0,
      rows: 10,
      branding: "default",
      portal: "rdmp"
    });
    expect(response.body.data).to.be.an("array");
    expect(response.body.data[0]).to.include({
      label: "DataCite Metadata Schema Documentation (10.5438/0014) - DataCite, 2017",
      value: "10.5438/0014",
      sourceType: "service"
    });
    expect(response.body.meta.total).to.equal(1);
    expect(response.body.meta.source).to.equal("datacite");
  });

  it("returns 400 for invalid paging params", async function () {
    const response = await agent
      .post("/default/rdmp/service/vocab/dataciteDois")
      .set('X-CSRF-Token', await csrfToken(agent))
      .set("X-Source", "jsclient")
      .set("X-ReDBox-Api-Version", "2.0")
      .send({
        search: "10.5438/0014",
        start: -1,
        rows: 0
      })
      .expect(400);

    expect(response.body.errors[0].code).to.equal("invalid-query-params");
  });

  it("returns 404 for missing service config", async function () {
    const response = await agent
      .post("/default/rdmp/service/vocab/notConfigured")
      .set('X-CSRF-Token', await csrfToken(agent))
      .set("X-Source", "jsclient")
      .set("X-ReDBox-Api-Version", "2.0")
      .send({
        search: "smith",
        start: 0,
        rows: 10
      })
      .expect(404);

    expect(response.body.errors[0].code).to.equal("service-lookup-not-configured");
  });

  it("returns 500 for invalid service responses", async function () {
    lookupStub = sinon.stub(service('DoiService'), "lookupDataciteDois").resolves({
      data: [
        {
          label: "",
          value: "10.5438/broken"
        }
      ]
    });

    const response = await agent
      .post("/default/rdmp/service/vocab/dataciteDois")
      .set('X-CSRF-Token', await csrfToken(agent))
      .set("X-Source", "jsclient")
      .set("X-ReDBox-Api-Version", "2.0")
      .send({
        search: "10.5438/broken",
        start: 0,
        rows: 10
      })
      .expect(500);

    expect(response.body.errors[0].code).to.equal("service-lookup-invalid-response");
  });
});

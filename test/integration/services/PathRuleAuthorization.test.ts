import supertest from "supertest";
import { firstValueFrom } from "rxjs";

describe("Path-rule authorization consistency (HTTP integration)", function () {
  this.timeout(60_000);

  let app: any;
  let adminAgent: supertest.Agent;
  let researcherAgent: supertest.Agent;
  let researcherUsername: string;
  let researcherUserId: string;

  before(async function () {
    app = (sails as any).hooks.http.app;
    adminAgent = supertest.agent(app);
    researcherAgent = supertest.agent(app);

    const brand = BrandingService.getDefault();
    const researcherRoleIds = RolesService.getRoleIds(brand.roles, ["Researcher"]);
    researcherUsername = `pathauthres${Date.now()}`;

    const researcherUser = await firstValueFrom(
      UsersService.addLocalUser(
        researcherUsername,
        "Path Auth Researcher",
        `${researcherUsername}@example.edu.au`,
        "RBTest123!"
      )
    );
    await firstValueFrom(UsersService.updateUserRoles(researcherUser.id, researcherRoleIds));
    researcherUserId = String(researcherUser.id);

    await adminAgent
      .post("/user/login_local")
      .set("X-Source", "jsclient")
      .send({
        username: "admin",
        password: "rbadmin",
        branding: "default",
        portal: "rdmp",
      })
      .expect(200);

    await researcherAgent
      .post("/user/login_local")
      .set("X-Source", "jsclient")
      .send({
        username: researcherUsername,
        password: "RBTest123!",
        branding: "default",
        portal: "rdmp",
      })
      .expect(200);
  });

  after(async function () {
    if (researcherUserId && typeof User !== "undefined") {
      await User.destroy({ id: researcherUserId });
    }
  });

  const portalVariants = ["rdmp", "rdmp.v2", "portal+1", "portal@org", "portal;v=1"];

  for (const portal of portalVariants) {
    it(`enforces identical admin/researcher/anonymous permissions on protected endpoints for portal "${portal}"`, async function () {
      const protectedAdminPath = `/default/${portal}/admin/users/get`;
      const protectedApiPath = `/default/${portal}/api/harvest-runs`;

      // Anonymous user denied on JSON admin & API endpoints with no protected data
      const anonAdmin = await supertest(app)
        .get(protectedAdminPath)
        .set("Content-Type", "application/json")
        .expect(403);
      expect(anonAdmin.body).to.not.have.property("users");

      const anonApi = await supertest(app)
        .get(protectedApiPath)
        .expect(403);
      expect(anonApi.body).to.deep.equal({ message: "Access Denied" });

      // Authenticated researcher (lacking Admin role) denied with 403
      await researcherAgent
        .get(protectedAdminPath)
        .set("Content-Type", "application/json")
        .expect(403);

      await researcherAgent
        .get(protectedApiPath)
        .expect(403);

      // Administrator allowed identically across portals
      const adminRes = await adminAgent
        .get(protectedAdminPath)
        .set("Content-Type", "application/json")
        .expect(200);
      expect(adminRes.body).to.be.an("array");
    });

    it(`preserves anonymous access to intentionally public /home for portal "${portal}"`, async function () {
      await supertest(app)
        .get(`/default/${portal}/home`)
        .expect(200);
    });
  }

  it("prevents unprivileged state mutation on /user/genKey regardless of portal characters", async function () {
    const beforeUser = await User.findOne({ id: researcherUserId });
    expect(beforeUser?.token).to.not.be.ok;

    await researcherAgent
      .post("/default/rdmp.v2/user/genKey")
      .set("Content-Type", "application/json")
      .send({ userid: researcherUserId })
      .expect(403);

    const afterUser = await User.findOne({ id: researcherUserId });
    expect(afterUser?.token).to.not.be.ok;
  });

  it("rejects unknown branding with 404 regardless of portal characters", async function () {
    for (const portal of ["rdmp", "rdmp.v2"]) {
      await supertest(app)
        .get(`/unknown-brand/${portal}/admin/users/get`)
        .set("Content-Type", "application/json")
        .expect(404);
    }
  });
});

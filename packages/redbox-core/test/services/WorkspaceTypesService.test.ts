import { expect } from 'chai';
import * as sinon from 'sinon';
import { firstValueFrom } from 'rxjs';
import { createSinonStubLogger } from '../logger.test';
import { Services, type WorkspaceTypesInput } from '../../src/workspaces/WorkspaceTypes';

describe('WorkspaceTypesService', function () {
  let WorkspaceTypesService: Services.WorkspaceTypes;
  let config: WorkspaceTypesInput['config'];
  let workspaceTypes: ReturnType<typeof repository>;

  function repository() {
    return {
      removeForBrand: sinon.stub().resolves(),
      createDefinition: sinon.stub().resolves({ id: 'wt-1' }),
      listForBrand: sinon.stub().resolves([]),
      findByName: sinon.stub().resolves(null),
      setLogo: sinon.stub(),
    };
  }

  beforeEach(function () {
    workspaceTypes = repository();
    config = {
      workspacetype: {
        gitlab: {
          name: 'gitlab',
          label: 'GitLab',
          subtitle: 'Git Repository',
          description: 'GitLab workspace for code repositories',
          logo: '/assets/images/gitlab.png',
          externallyProvisioned: true
        },
        omero: {
          name: 'omero',
          label: 'OMERO',
          subtitle: 'Image Repository',
          description: 'OMERO workspace for microscopy images',
          logo: '/assets/images/omero.png',
          externallyProvisioned: false
        }
      },
    };
    WorkspaceTypesService = new Services.WorkspaceTypes({
      references: { workspaceTypes }, config, log: createSinonStubLogger(sinon), bootstrapProviders: [],
    });
  });

  afterEach(() => { sinon.restore(); });

  const brand = { id: 'brand-1', name: 'default' };

  describe('bootstrap', function () {
    it('should destroy existing workspace types and create new ones', async function () {
      const result = await firstValueFrom(WorkspaceTypesService.bootstrap(brand));
      expect(workspaceTypes.removeForBrand.calledOnceWithExactly(brand.id)).to.be.true;
      expect(workspaceTypes.removeForBrand.calledBefore(workspaceTypes.createDefinition)).to.be.true;
      expect(workspaceTypes.createDefinition.args).to.deep.equal([
        [{ ...config.workspacetype.gitlab, branding: brand.id }],
        [{ ...config.workspacetype.omero, branding: brand.id }],
      ]);
      expect(result).to.deep.equal([{ id: 'wt-1' }, { id: 'wt-1' }]);
    });

    it('should handle empty workspace type configuration', async function () {
      config.workspacetype = {};
      expect(await firstValueFrom(WorkspaceTypesService.bootstrap(brand))).to.deep.equal([]);
      expect(workspaceTypes.removeForBrand.calledOnceWithExactly(brand.id)).to.be.true;
      expect(workspaceTypes.createDefinition.called).to.be.false;
    });
  });

  describe('create', function () {
    it('should create a workspace type with correct properties', async function () {
      const workspaceType = {
        name: 'test-workspace',
        label: 'Test Workspace',
        subtitle: 'Test subtitle',
        description: 'Test description',
        logo: '/assets/test.png',
        externallyProvisioned: true
      };

      const values = { ...workspaceType, branding: brand.id };
      const stored = { id: 'wt-1', ...values };
      workspaceTypes.createDefinition.resolves(stored);
      expect(await firstValueFrom(WorkspaceTypesService.create(brand, workspaceType))).to.deep.equal(stored);
      expect(workspaceTypes.createDefinition.calledOnceWithExactly(values)).to.be.true;
    });
  });

  describe('get', function () {
    it('should return all workspace types for a brand', async function () {
      const rows = [
        { id: 'wt-1', name: 'gitlab', branding: 'brand-1' },
        { id: 'wt-2', name: 'omero', branding: 'brand-1' },
      ];
      workspaceTypes.listForBrand.resolves(rows);
      expect(await firstValueFrom(WorkspaceTypesService.get(brand))).to.deep.equal(rows);
      expect(workspaceTypes.listForBrand.calledOnceWithExactly(brand.id)).to.be.true;
    });

    it('should return empty array when no workspace types exist', async function () {
      expect(await firstValueFrom(WorkspaceTypesService.get(brand))).to.be.an('array').that.is.empty;
      expect(workspaceTypes.listForBrand.calledOnceWithExactly(brand.id)).to.be.true;
    });
  });

  describe('getOne', function () {
    it('should return a specific workspace type by name', async function () {
      const row = { id: 'wt-1', name: 'gitlab', label: 'GitLab', branding: 'brand-1' };
      workspaceTypes.findByName.resolves(row);
      expect(await firstValueFrom(WorkspaceTypesService.getOne(brand, 'gitlab'))).to.deep.equal(row);
      expect(workspaceTypes.findByName.calledOnceWithExactly(brand.id, 'gitlab')).to.be.true;
    });

    it('should return null when workspace type not found', async function () {
      expect(await firstValueFrom(WorkspaceTypesService.getOne(brand, 'nonexistent'))).to.be.null;
      expect(workspaceTypes.findByName.calledOnceWithExactly(brand.id, 'nonexistent')).to.be.true;
    });
  });

  describe('exports', function() {
    it('should export all public methods', function() {
      const exported = WorkspaceTypesService;

      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('create');
      expect(exported).to.have.property('get');
      expect(exported).to.have.property('getOne');
    });
  });
});

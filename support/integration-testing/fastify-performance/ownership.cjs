'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { protocol: p, hash } = require('./protocol.cjs');
const { assertDisposableState } = require('./state.cjs');
const ports = { mongo: [p.mongoPort], solr: [p.solrPort], proxy: [p.proxyPort, p.tlsPort],
  portal: [p.portalPort, p.controlPort] };
const label = 'org.redbox.fm007.run';
function sockets() {
  return ['tcp', 'tcp6'].flatMap(file => fs.readFileSync('/proc/net/' + file, 'utf8').trim()
    .split('\n').slice(1).map(line => line.trim().split(/\s+/)).filter(fields => fields[3] === '0A')
    .map(fields => {
      const [address, port] = fields[1].split(':');
      return { address, port: parseInt(port, 16), inode: fields[9] };
    }));
}
function verifyPorts(role, listeners, owned) {
  for (const port of ports[role]) {
    const matches = listeners.filter(row => row.port === port);
    assert.equal(matches.length, 1, 'require one listener on ' + port);
    const { address, inode } = matches[0];
    assert(['0100007F', '0000000000000000FFFF00000100007F'].includes(address), 'require IPv4 loopback');
    assert(owned.includes('socket:[' + inode + ']'), 'foreign listener on ' + port);
  }
}
function verify(role, record, info, running) {
  assert(Object.hasOwn(ports, role));
  assert.match(record.ids[role], /^[a-f0-9]{64}$/);
  assert.equal(info.Id, record.ids[role]);
  assert.equal(info.Name, '/fm007-' + role);
  assert.equal(info.Config.Labels[label], record.token);
  assert.equal(info.Config.Labels[label + '.binding'], record.binding);
  assert.equal(info.HostConfig.NetworkMode, 'host');
  assert(['', 'private'].includes(info.HostConfig.PidMode), 'require private PID namespace');
  if (running) assert(info.State.Running && !info.State.Paused && !info.State.Restarting);
  return info.Id;
}
function vacant(docker, roles) {
  const names = docker(['ps', '-a', '--format', '{{.Names}}']).split('\n');
  for (const role of roles) assert(!names.includes('fm007-' + role), 'container collision: ' + role);
  const reserved = roles.flatMap(role => ports[role]);
  if (roles.includes('solr')) reserved.push(18571);
  for (const row of sockets()) assert(!reserved.includes(row.port), 'occupied port ' + row.port);
}
function ownership(paths, docker) {
  const state = paths.STATE;
  const file = path.join(state, '.fm007-ownership.json');
  const binding = hash(JSON.stringify(paths) + hash(fs.readFileSync(path.join(paths.OUTPUT, 'artifact.json'))));
  let record;
  function read(refresh = false) {
    assertDisposableState(state);
    const stat = fs.lstatSync(file);
    assert(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1);
    const value = JSON.parse(fs.readFileSync(file));
    assert.equal(value.binding, binding);
    assert.match(value.token, /^[a-f0-9-]{36}$/);
    if (record) {
      assert.equal(value.token, record.token);
      if (!refresh) assert.deepEqual(value, record);
    }
    record = value;
  }
  function save() {
    const tmp = file + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  function begin() {
    assertDisposableState(state);
    assert(!fs.existsSync(file));
    assert.equal(docker(['ps', '-q']), '', 'exclusive host required');
    vacant(docker, Object.keys(ports));
    assertDisposableState(state, { create: true });
    assert.deepEqual(fs.readdirSync(state), ['.fm007-disposable-state'], 'require empty marked state');
    record = { token: randomUUID(), binding, ids: {} };
    fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  }
  function inspect(role, running = false) {
    read();
    const id = record.ids[role];
    assert.match(id, /^[a-f0-9]{64}$/);
    return verify(role, record, JSON.parse(docker(['container', 'inspect', id]))[0], running);
  }
  function launch(role, args) {
    read();
    assert(!record.ids[role]);
    vacant(docker, [role]);
    const id = docker(['run', '--label', label + '=' + record.token, '--label', label + '.binding=' + binding,
      '--name', 'fm007-' + role, ...args]);
    assert.match(id, /^[a-f0-9]{64}$/);
    record.ids[role] = id;
    save();
    return inspect(role, true);
  }
  function listeners(role) {
    const id = inspect(role, true);
    const user = { mongo: 'mongodb', solr: 'solr', proxy: '0' }[role];
    const fds = docker(['exec', ...(user ? ['--user', user] : []), id, 'sh', '-c',
      'ls -l /proc/[0-9]*/fd 2>/dev/null || :']).match(/socket:\[\d+\]/g) || [];
    const rows = sockets();
    verifyPorts(role, rows, fds);
    if (role === 'solr') {
      for (const row of rows.filter(item => item.port === 18571)) {
        assert(['0100007F', '00000000000000000000000001000000'].includes(row.address));
        assert(fds.includes('socket:[' + row.inode + ']'));
      }
    }
    return id;
  }
  function services() {
    for (const role of ['mongo', 'proxy', 'solr']) listeners(role);
  }
  function beforeSample() {
    services();
    assert(!record.ids.portal);
    vacant(docker, ['portal']);
  }
  function remove(role) {
    const id = inspect(role);
    docker(['rm', '-fv', id]);
    delete record.ids[role];
    save();
  }
  function clean() {
    read(true);
    for (const role of Object.keys(record.ids)) inspect(role);
    vacant(docker, Object.keys(ports).filter(role => !record.ids[role]));
    for (const role of ['portal', 'proxy', 'solr', 'mongo']) if (record.ids[role]) remove(role);
    read();
    assert.deepEqual(record.ids, {});
    for (const part of ['app', 'staging', 'primary', 'figshare-staging', 'tls']) {
      assertDisposableState(state);
      fs.rmSync(path.join(state, part), { force: true, recursive: true });
    }
    fs.unlinkSync(file);
  }
  return { begin, launch, inspect, listeners, services, beforeSample, remove, clean };
}
module.exports = { ownership, verify, verifyPorts, vacant };

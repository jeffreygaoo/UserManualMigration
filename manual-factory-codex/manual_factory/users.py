"""Persistent accounts and revocable, expiring sessions; no plaintext passwords."""
import hashlib,hmac,secrets,time,re
from .database import now,identifier,audit
from .settings import Principal
from .errors import FactoryError

def password_hash(password):
    if not 10<=len(password)<=256:raise FactoryError('INPUT_INVALID','Password must contain 10 to 256 characters')
    salt=secrets.token_bytes(16)
    return salt.hex()+':'+hashlib.pbkdf2_hmac('sha256',password.encode(),salt,600000).hex()

def verify(password,stored):
    salt,expected=stored.split(':')
    return hmac.compare_digest(hashlib.pbkdf2_hmac('sha256',password.encode(),bytes.fromhex(salt),600000).hex(),expected)

_DUMMY=password_hash(secrets.token_urlsafe(24))
SYSTEM_USERNAME='systemuser'

class Users:
    def __init__(self,service):
        self.service=service;self.db=service.db;self.settings=service.settings
        with self.db.transaction() as con:
            con.executescript('''CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,role TEXT NOT NULL,active INTEGER NOT NULL,password_hash TEXT,version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_sessions(digest TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts(username TEXT PRIMARY KEY,count INTEGER NOT NULL,started REAL NOT NULL);''')
            con.execute('BEGIN IMMEDIATE')
            if 'deleted_at' not in {r['name'] for r in con.execute('PRAGMA table_info(users)')}:
                con.execute('ALTER TABLE users ADD COLUMN deleted_at TEXT')
            if 'is_system' not in {r['name'] for r in con.execute('PRAGMA table_info(users)')}:
                con.execute('ALTER TABLE users ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0')
            for _,actor in self.settings.accounts:
                con.execute('INSERT OR IGNORE INTO users(id,username,role,active,created_at) VALUES(?,?,?,1,?)',(actor.id,actor.id.lower(),actor.role,now()))
            con.execute('INSERT OR IGNORE INTO users(id,username,role,active,created_at,is_system) VALUES(?,?,?,1,?,1)',(SYSTEM_USERNAME,SYSTEM_USERNAME,'admin',now()))
        self.dummy=_DUMMY
    def authenticate(self,token):
        with self.db.read() as con:
            row=con.execute('SELECT u.* FROM users u JOIN user_sessions s ON u.id=s.user_id WHERE s.digest=? AND s.expires>?',(hashlib.sha256(token.encode()).hexdigest(),time.time())).fetchone()
        if not row or not row['active'] or row['deleted_at']:raise FactoryError('UNAUTHORIZED','Invalid or expired login')
        return Principal(row['id'],row['role'])
    def public(self,row):return {**{key:row[key] for key in ('id','username','role','active','version','created_at')},'protected':bool(row['is_system'])}
    def protected(self,uid):
        with self.db.read() as con:
            row=con.execute('SELECT is_system FROM users WHERE id=?',(uid,)).fetchone()
            return bool(row and row['is_system'])
    def bootstrap_system(self,password):
        """Local operator initialization only; no HTTP endpoint or embedded secret."""
        hashed=password_hash(password)
        with self.db.transaction() as con:
            row=con.execute('SELECT * FROM users WHERE username=?',(SYSTEM_USERNAME,)).fetchone()
            if not row or not row['is_system']:raise FactoryError('USER_EXISTS','Reserved username is already used by an ordinary account')
            if row['password_hash']:
                if not verify(password,row['password_hash']):raise FactoryError('USER_PROTECTED','System administrator is already initialized')
                return {'initialized':False}
            con.execute('UPDATE users SET password_hash=?,version=version+1 WHERE id=?',(hashed,row['id']))
            audit(con,row['id'],None,'user.system.initialize',row['id'])
        return {'initialized':True}
    def list(self,actor,directory=False):
        if not directory:self.service.require_role(actor,'admin')
        with self.db.read() as con:return [self.public(r) for r in con.execute('SELECT * FROM users WHERE deleted_at IS NULL'+(' AND active=1' if directory else '')+' ORDER BY username')]
    def create(self,actor,username,password,role):
        self.service.require_role(actor,'admin');username=username.strip().lower()
        if username==SYSTEM_USERNAME:raise FactoryError('USER_PROTECTED','Reserved system administrator username')
        if not re.fullmatch(r'[a-z0-9][a-z0-9_.-]{0,63}',username):raise FactoryError('INPUT_INVALID','Use 1-64 letters, digits, dots, underscores or hyphens')
        hashed=password_hash(password)
        with self.db.transaction() as con:
            if con.execute('SELECT 1 FROM users WHERE username=?',(username,)).fetchone():raise FactoryError('USER_EXISTS','Username already exists')
            uid=identifier('user');con.execute('INSERT INTO users(id,username,role,active,password_hash,version,created_at) VALUES(?,?,?,1,?,1,?)',(uid,username,role,hashed,now()));audit(con,actor.id,None,'user.create',uid)
            return self.public(con.execute('SELECT * FROM users WHERE id=?',(uid,)).fetchone())
    def update(self,actor,uid,version,role,active):
        self.service.require_role(actor,'admin')
        with self.db.transaction() as con:
            row=con.execute('SELECT * FROM users WHERE id=?',(uid,)).fetchone()
            if not row or row['deleted_at']:raise FactoryError('NOT_FOUND','User not found')
            if row['is_system']:raise FactoryError('USER_PROTECTED','System administrator cannot be modified')
            if row['version']!=version:raise FactoryError('REVISION_CONFLICT','Account changed; reload')
            if actor.id==uid and (not active or role!='admin'):raise FactoryError('INPUT_INVALID','Cannot disable or demote your own administrator account')
            if row['active'] and row['role']=='admin' and (not active or role!='admin') and con.execute("SELECT count(*) FROM users WHERE active=1 AND role='admin'").fetchone()[0]<=1:raise FactoryError('INPUT_INVALID','An active administrator must remain')
            con.execute('UPDATE users SET role=?,active=?,version=version+1 WHERE id=?',(role,int(active),uid));con.execute('DELETE FROM user_sessions WHERE user_id=?',(uid,));audit(con,actor.id,None,'user.update',uid)
            return self.public(con.execute('SELECT * FROM users WHERE id=?',(uid,)).fetchone())
    def reset(self,actor,uid,password,current=None):
        if actor.id!=uid:self.service.require_role(actor,'admin')
        hashed=password_hash(password)
        with self.db.transaction() as con:
            row=con.execute('SELECT * FROM users WHERE id=?',(uid,)).fetchone()
            if not row or row['deleted_at']:raise FactoryError('NOT_FOUND','User not found')
            if row['is_system']:raise FactoryError('USER_PROTECTED','System administrator password cannot be changed')
            if current is not None and (not row['password_hash'] or not verify(current,row['password_hash'])):raise FactoryError('UNAUTHORIZED','Current password is incorrect')
            con.execute('UPDATE users SET password_hash=?,version=version+1 WHERE id=?',(hashed,uid));con.execute('DELETE FROM user_sessions WHERE user_id=?',(uid,));audit(con,actor.id,None,'user.password',uid)
        return {'updated':True}
    def login(self,username,password):
        username=username.strip().lower();stamp=time.time();key=hashlib.sha256(username.encode()).hexdigest()
        with self.db.transaction() as con:
            con.execute('DELETE FROM login_attempts WHERE started<?',(stamp-300,))
            if con.execute('SELECT count(*) FROM login_attempts').fetchone()[0]>=10000:raise FactoryError('LOGIN_RATE_LIMIT','Login capacity reached; retry later')
            attempt=con.execute('SELECT * FROM login_attempts WHERE username=?',(key,)).fetchone()
            if attempt and stamp-attempt['started']<300 and attempt['count']>=5:raise FactoryError('LOGIN_RATE_LIMIT','Too many attempts; retry after five minutes')
            if attempt and stamp-attempt['started']>=300:con.execute('DELETE FROM login_attempts WHERE username=?',(key,))
            # Reserve before password verification, including concurrent attempts.
            con.execute('INSERT INTO login_attempts VALUES(?,1,?) ON CONFLICT(username) DO UPDATE SET count=count+1',(key,stamp))
        with self.db.read() as con:row=con.execute('SELECT * FROM users WHERE username=?',(username,)).fetchone()
        valid=verify(password,(row['password_hash'] if row and row['password_hash'] else self.dummy))
        if not valid or not row or not row['active'] or not row['password_hash']:raise FactoryError('UNAUTHORIZED','Invalid username or password')
        token=secrets.token_urlsafe(32)
        with self.db.transaction() as con:
            current=con.execute('SELECT * FROM users WHERE id=?',(row['id'],)).fetchone()
            if not current['active'] or current['password_hash']!=row['password_hash']:raise FactoryError('UNAUTHORIZED','Account changed; login again')
            row=current
            con.execute('DELETE FROM login_attempts WHERE username=?',(key,));con.execute('DELETE FROM user_sessions WHERE expires<?',(stamp,));con.execute('INSERT INTO user_sessions VALUES(?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),row['id'],stamp+8*3600));audit(con,row['id'],None,'user.login',row['id'])
        return {'token':token,'expires_in':8*3600,'actor':{'id':row['id'],'role':row['role'],'username':row['username'],'protected':bool(row['is_system'])}}
    def logout(self,token):
        with self.db.transaction() as con:con.execute('DELETE FROM user_sessions WHERE digest=?',(hashlib.sha256(token.encode()).hexdigest(),))
        return {'logged_out':True}

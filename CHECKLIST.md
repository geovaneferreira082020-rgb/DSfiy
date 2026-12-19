# Checklist de deploy e verificação

## 1. Lockfiles (uma vez, com rede)

```bash
cd server && npm install --package-lock-only && cd ..
cd client-electron && npm install --package-lock-only && cd ..
git add server/package-lock.json client-electron/package-lock.json

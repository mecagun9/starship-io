# STARSHIP.IO — Oracle 서버 배포 가이드

## 1단계: GitHub에 올리기 (로컬 PC에서)

```bash
cd "C:\claude cowork\STARSHIP.IO"
git init
git add .
git commit -m "init: starship.io game"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/starship-io.git
git push -u origin main
```

> GitHub에서 미리 빈 레포(starship-io) 만들어두세요.

---

## 2단계: Oracle 서버 접속

```bash
ssh ubuntu@YOUR_ORACLE_IP
# 또는 oracle linux면:
ssh opc@YOUR_ORACLE_IP
```

---

## 3단계: Node.js 설치 (nvm 사용)

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
source ~/.bashrc
nvm install 20
nvm use 20
node -v   # v20.x.x 나오면 OK
```

---

## 4단계: 코드 받기 + 의존성 설치

```bash
git clone https://github.com/YOUR_USERNAME/starship-io.git
cd starship-io
npm install
```

---

## 5단계: 방화벽 포트 열기

**Oracle 콘솔에서 (웹 브라우저):**
1. Compute → Instances → 인스턴스 클릭
2. Subnet → Security List → Ingress Rules 추가
   - Source CIDR: `0.0.0.0/0`
   - Port: `3000`

**서버 OS 방화벽:**
```bash
# Ubuntu
sudo ufw allow 3000

# Oracle Linux (firewalld)
sudo firewall-cmd --permanent --add-port=3000/tcp
sudo firewall-cmd --reload
```

---

## 6단계: PM2로 실행 (서버 꺼져도 유지)

```bash
npm install -g pm2
pm2 start server.js --name starship-io
pm2 save
pm2 startup   # 부팅 시 자동 시작 설정 (출력된 명령어 복붙)
```

---

## 7단계: 접속 테스트

브라우저에서:
```
http://YOUR_ORACLE_IP:3000
```

---

## 업데이트 방법 (코드 수정 후)

```bash
# 로컬에서
git add . && git commit -m "update" && git push

# 서버에서
cd starship-io
git pull
pm2 restart starship-io
```

---

## 유용한 PM2 명령어

```bash
pm2 list           # 실행 중인 프로세스 목록
pm2 logs starship-io  # 실시간 로그
pm2 restart starship-io
pm2 stop starship-io
```

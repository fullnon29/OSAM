// 로컬 데이터 저장소. 브라우저의 localStorage 대신, 이 프로그램 폴더의
// userData\data.json 파일 하나에 전부 저장한다(참고 사이트의 "이 기기에만
// 저장" 원칙과 동일 — 서버 전송 없음).
const { readFileSync, writeFileSync, existsSync, copyFileSync } = require("node:fs");
const path = require("node:path");

const EMPTY = {
  center: { name: "", counselorName: "", startMonth: "" }, // 기관정보
  counselors: [], // 상담직원(사회복지사 등) 목록: [{id, name}]
  staff: [], // 직원: [{id, name, startMonth}]
  beneficiaries: [], // 수급자: [{id, name, grade, startMonth, fixedWeek, conditions, planSummary, guardianName, guardianRelation,
  // caregiverName(현재 담당 요양보호사), caregiverHistory:[{caregiverName, changedAt}] — 2건 이상이면 실제 교체가
  // 있었다는 뜻이라, 마지막 항목의 changedAt+14일을 지표19② 상담 기한으로 계산한다}]
  staffConsults: [], // 직원 상담기록: [{id, staffId, year, quarter, date, time, method, items:{건강상태:{level,note},...}, topics:[...], content, actionNeeded, actionPlan, actionDueDate, createdAt}]
  beneficiaryConsults: [], // 수급자 상담기록: [{id, beneficiaryId, year, month, reason, date, startTime, endTime, method, attendee, items:{...}, content, actionNeeded, actionPlan, createdAt}]
  staffMeetings: [], // 직원회의(월례, 센터 전체): [{id, year, month, dateText, location, facilitator, agenda, qna, content, targetCount, attendCount, note, content, importedFrom, createdAt}]
  staffTrainings: [], // 직원교육(월례, 센터 전체): [{id, year, month, dateText, location, instructor, content, note, importedFrom, createdAt}]
  trainingPlans: [], // 연간 교육계획서: [{id, year, rawText, importedFrom, createdAt}]
  laborCouncils: [], // 노사협의회(분기별): [{id, year, quarter, dateText, location, agenda, report, resolution, followUp, note, content, importedFrom, createdAt}]
  steeringCommittees: [], // 운영위원회(반기별): [{id, year, half, dateText, location, agenda, result, content, importedFrom, createdAt}]
  caseMeetings: [], // 사례회의(비정기, 연 1~4회): [{id, year, period, dateText, location, leader, beneficiary, reason, content, result, note, importedFrom, createdAt}]
};

let dataFile = null;

function init(userDataDir) {
  dataFile = path.join(userDataDir, "data.json");
}

function load() {
  if (!existsSync(dataFile)) return JSON.parse(JSON.stringify(EMPTY));
  try {
    const raw = JSON.parse(readFileSync(dataFile, "utf8"));
    return Object.assign(JSON.parse(JSON.stringify(EMPTY)), raw);
  } catch (e) {
    return JSON.parse(JSON.stringify(EMPTY));
  }
}

function save(data) {
  // 저장 직전 이전 버전을 백업 하나 남겨둔다 (실수로 지운 경우 대비).
  if (existsSync(dataFile)) {
    try {
      copyFileSync(dataFile, dataFile + ".bak");
    } catch (e) {
      // 무시
    }
  }
  writeFileSync(dataFile, JSON.stringify(data, null, 1), "utf8");
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

module.exports = { init, load, save, newId, EMPTY };

const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";
const ADMIN_EMAIL = "naiknjagadish@gmail.com";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user cannot read or write any collection", async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  const past = new Date(Date.now() - 2000);
  await assertFails(unauth.collection("users").doc(ALICE_UID).get());
  await assertFails(unauth.collection("trainingModules").where("visibility", "==", "public").get());
  await assertFails(
    unauth.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Anon",
      role: "student",
      preferredSector: "MANUFACTURING",
      completedModulesCount: 0,
      bestQuizScore: 0,
      arSessionsCompleted: 0,
      createdAt: past,
      updatedAt: past,
    })
  );
});

test("User profile enforces student role on create, owner isolation, and immutable fields", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, { email: "alice@example.com", email_verified: true }).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID, { email: "bob@example.com", email_verified: true }).firestore();
  const past = new Date(Date.now() - 5000);

  // Valid create
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice Trainee",
      role: "student",
      preferredSector: "MANUFACTURING",
      completedModulesCount: 0,
      bestQuizScore: 0,
      arSessionsCompleted: 0,
      createdAt: past,
      updatedAt: past,
    })
  );

  // Bob cannot read or update Alice's profile
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).update({ displayName: "Hacked", updatedAt: new Date(Date.now() - 1000) }));

  // Alice cannot self-escalate to admin
  await assertFails(aliceDb.collection("users").doc(ALICE_UID).update({ role: "admin", updatedAt: new Date(Date.now() - 1000) }));

  // Cannot create directly as admin
  await assertFails(
    bobDb.collection("users").doc(BOB_UID).set({
      userId: BOB_UID,
      displayName: "Evil Bob",
      role: "admin",
      preferredSector: "MINING",
      completedModulesCount: 0,
      bestQuizScore: 0,
      arSessionsCompleted: 0,
      createdAt: past,
      updatedAt: past,
    })
  );

  // Valid partial update
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      preferredSector: "MINING",
      completedModulesCount: 1,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject ghost field
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isVerified: true,
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("Progress, quizzes, certificates, hazards, and videoLessons isolate per user", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const past = new Date(Date.now() - 4000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("progress").doc("cnc_01").set({
      userId: ALICE_UID,
      moduleId: "cnc_01",
      moduleTitle: "CNC Safety",
      sector: "MANUFACTURING",
      status: "completed",
      score: 90,
      inspectionStepsCompleted: 8,
      arCompleted: true,
      completedAt: past,
      updatedAt: past,
    })
  );
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("progress").doc("cnc_01").get());
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("progress").get());

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("quizAttempts").doc("attempt_1").set({
      userId: ALICE_UID,
      sourceType: "SIMULATION",
      sourceId: "cnc_sim",
      title: "CNC Guard Check",
      sector: "MANUFACTURING",
      difficulty: "INTERMEDIATE",
      score: 88,
      totalQuestions: 8,
      passed: true,
      selectedPpe: ["Safety Glasses", "Steel Toe Boots"],
      createdAt: past,
    })
  );
  // Quiz attempts are immutable
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("quizAttempts").doc("attempt_1").update({ score: 100 })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("certificates").doc("cert_1").set({
      userId: ALICE_UID,
      moduleId: "cnc_sim",
      title: "CNC Safety Mastery",
      sector: "MANUFACTURING",
      score: 88,
      recipientName: "Alice Trainee",
      certificateCode: "ARS-CNC-2026-01",
      issuedAt: past,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("generatedHazards").doc("haz_1").set({
      userId: ALICE_UID,
      sector: "MINING",
      category: "Gas leakage and toxic atmosphere",
      title: "Methane Pocket Alert",
      difficulty: "ADVANCED",
      description: "Elevated methane reading near active heading.",
      consequences: ["Asphyxiation", "Ignition explosion"],
      preventiveMeasures: ["Evacuate heading", "Restore auxiliary ventilation"],
      recommendedPpe: ["Multi-gas detector", "Self-rescuer"],
      exercisePrompt: "Select immediate evacuation steps.",
      assessmentQuestion: "What action comes first upon gas alarm?",
      assessmentOptions: ["Stop work and evacuate", "Continue cutting", "Remove sensor"],
      correctOptionIndex: 0,
      disclaimer: "Educational guidance only. Follow approved workplace SOPs.",
      createdAt: past,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("videoLessons").doc("vid_1").set({
      userId: ALICE_UID,
      title: "Lockout Tagout Briefing",
      sector: "MANUFACTURING",
      hazardCategory: "Electrical hazards",
      durationLabel: "04:30",
      scriptText: "Scene 1: De-energize main breaker...",
      storyboardSteps: ["Scene 1: Main panel", "Scene 2: Apply padlock"],
      completed: false,
      progressPercent: 45,
      quizPassed: false,
      createdAt: past,
      updatedAt: past,
    })
  );
  // Reject future timestamp
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("videoLessons").doc("vid_2").set({
      userId: ALICE_UID,
      title: "Bad Timestamp",
      sector: "MANUFACTURING",
      hazardCategory: "Electrical hazards",
      durationLabel: "01:00",
      scriptText: "Test",
      storyboardSteps: [],
      completed: false,
      progressPercent: 0,
      quizPassed: false,
      createdAt: new Date(Date.now() + 60000),
      updatedAt: new Date(Date.now() + 60000),
    })
  );
});

test("Training modules enforce verified admin writes and public visibility query filter", async () => {
  const adminDb = testEnv.authenticatedContext("admin_uid", { email: ADMIN_EMAIL, email_verified: true }).firestore();
  const spoofAdminDb = testEnv.authenticatedContext("spoof_uid", { email: ADMIN_EMAIL, email_verified: false }).firestore();
  const studentDb = testEnv.authenticatedContext(ALICE_UID, { email: "alice@example.com", email_verified: true }).firestore();
  const past = new Date(Date.now() - 3000);

  const modulePayload = {
    title: "Ventilation Failure Drill",
    sector: "MINING",
    category: "Underground ventilation failures",
    difficulty: "INTERMEDIATE",
    description: "Inspect airflow sensors and emergency refuge bays.",
    hazardLevel: "CRITICAL",
    visibility: "public",
    createdBy: "admin_uid",
    createdAt: past,
    updatedAt: past,
  };

  // Unverified email spoof rejected
  await assertFails(spoofAdminDb.collection("trainingModules").doc("mod_1").set({ ...modulePayload, createdBy: "spoof_uid" }));
  // Regular student rejected
  await assertFails(studentDb.collection("trainingModules").doc("mod_1").set({ ...modulePayload, createdBy: ALICE_UID }));
  // Verified admin succeeds
  await assertSucceeds(adminDb.collection("trainingModules").doc("mod_1").set(modulePayload));

  // Student filtered query succeeds; unfiltered query fails
  await assertSucceeds(studentDb.collection("trainingModules").where("visibility", "==", "public").get());
  await assertFails(studentDb.collection("trainingModules").get());
});

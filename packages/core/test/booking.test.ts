import { describe, expect, test } from "vitest";
import { MaccabiReaders, type ReadTransport } from "../src/readers";
import { FIXTURE_MEMBER_ID } from "./fixtures/test-rows";

const profile = { member_id: FIXTURE_MEMBER_ID, member_id_code: "0", f_name_hebrew: "דוגמה", l_name_hebrew: "בדיקה", f_name_english: "Example", l_name_english: "Fixture", birth_date: "2000-01-01", sex: "synthetic" };
const bootstrap = () => ({ logged_customer_info: { ...profile, age: { years: 25 }, phones: [{ phone_type: "ב", phone_prefix: "00", phone_no: 1111111 }] }, current_customer_info: { ...profile }, token: { content: "synthetic-api-token", success: true } });
const reference = { object_type: "S", object_id: "fixture-object", employee_id: "fixture-employee" };
const recent = { ...reference, pactitioner_name_title: "רופא לדוגמה", practitioner_id: "fixture-practitioner", clinic_address: { city: "עיר לדוגמה" } };
const provider = { provider_id: "fixture-provider", facility_id: "fixture-clinic", provider_role: "fixture-role", sap_key: { object_type: reference.object_type, object_Id: reference.object_id, employee_id: reference.employee_id } };
const source = () => new Response(`var api="/sonline/AppointmentOrderAPI/webapi/mac/",key="${"a".repeat(32)}"; const paths=["/odoro/session","/odoro/dialog"];`, { headers: { "content-type": "application/javascript" } });
const start = () => ({ session_id: "fixture-dialogue-session", request: { "@type": "options", options: { opt: [{ code: "2", description: "תור במרפאה" }] }, appoint: null, end: null } });
const slots = () => ({ appointment_id: null, message: ["בחרו תור"], request: { "@type": "appoint", end: null, appoint: { months: { view_month: "source-month", first_month: "source-month", last_month: "source-month" }, days: { day: [{ dayDate: "source-day", times: { time: ["0910"] } }] } } } });

class MockTransport implements ReadTransport {
  calls: { path: string; init?: RequestInit }[] = [];
  constructor(readonly responses: unknown[]) {}
  setApiToken() {}
  async request(input: string | URL, init?: RequestInit) {
    this.calls.push({ path: String(input), init });
    const next = this.responses.shift();
    return next instanceof Response ? next : Response.json(next);
  }
}

const setup = () => [bootstrap(), [recent], { is_eligible: true, future_appointments: [] }, { providers: { provider: [provider] } }, source(), start(), slots()];

describe("clinic booking", () => {
  test("sends the chosen time and returns the appointment id", async () => {
    const booked = { appointment_id: "appt-1", message: ["נקבע"], request: { "@type": "end", end: "1" } };
    const transport = new MockTransport([...setup(), booked]);
    const result = await (await MaccabiReaders.create(transport)).bookClinicAppointment(reference, { day: "source-day", time: "0910", confirm: true });
    expect(result.data).toMatchObject({ booked: true, appointment_id: "appt-1", day: "source-day", time: "0910" });
    const bodies = transport.calls.filter((call) => call.path.endsWith("/odoro/dialog")).map((call) => JSON.parse(String(call.init?.body)));
    expect(bodies.map((body) => body.response)).toEqual(["2", "0910"]);
    expect(JSON.stringify(result)).not.toContain("fixture-dialogue-session");
  });

  test("does not send a time that was not offered", async () => {
    const transport = new MockTransport(setup());
    await expect((await MaccabiReaders.create(transport)).bookClinicAppointment(reference, { day: "source-day", time: "9999", confirm: true })).rejects.toMatchObject({ code: "UNSUPPORTED_FLOW" });
    const bodies = transport.calls.filter((call) => call.path.endsWith("/odoro/dialog")).map((call) => JSON.parse(String(call.init?.body)));
    expect(bodies.map((body) => body.response)).toEqual(["2"]);
  });
});

describe("prescription renewal", () => {
  test("submits only a renewable prescription that is on the owner's list", async () => {
    const row = { doc_id: "rx-1", drug_name: "תרופה", drug_instructions: "מקור", from_date: "2026-01-01", to_date: "2026-06-01", largo_code: "LARGO1", is_prescription_renewal: true, purchase_status: 6, member_id: String(profile.member_id), member_id_code: 0 };
    const transport = new MockTransport([bootstrap(), { results: [row] }, { request_id: 77 }]);
    const result = await (await MaccabiReaders.create(transport)).requestPrescriptionRenewal({ docIds: ["rx-1"], remark: "נגמר", confirm: true });
    expect(result.data).toMatchObject({ submitted: true, request_id: "77", drugs: [{ drug_name: "תרופה", largo_code: "LARGO1" }] });
    const post = transport.calls.at(-1)!;
    expect(post.path).toContain("/CommunicationWithDoctorAPI/");
    expect(post.path.endsWith("/inquiries")).toBe(true);
    expect(JSON.parse(String(post.init?.body))).toMatchObject({ is_prescription_request: true, prescription_largo_code_list: [{ drug_name: "תרופה", largo_code: "LARGO1" }], member_remark: "נגמר" });
  });

  test("refuses a prescription that is not on the renewable list", async () => {
    const row = { doc_id: "rx-1", drug_name: "תרופה", drug_instructions: "מקור", from_date: "2026-01-01", to_date: "2026-06-01", is_prescription_renewal: true, purchase_status: 6, member_id: String(profile.member_id), member_id_code: 0 };
    const transport = new MockTransport([bootstrap(), { results: [row] }]);
    await expect((await MaccabiReaders.create(transport)).requestPrescriptionRenewal({ docIds: ["rx-other"], confirm: true })).rejects.toMatchObject({ code: "OWNER_MISMATCH" });
    expect(transport.calls.some((call) => call.init?.method === "POST" && String(call.path).includes("inquiries"))).toBe(false);
  });
});

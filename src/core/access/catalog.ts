import { MODULE_ACCESS, Permission, PERMISSIONS as P, ROLE_MANDATORY_DENIES, UserRole } from '../../types';

/**
 * THE ACCESS LIST — every module, every page in it and every action on that
 * page an account can be given. The Account Management page draws itself from
 * this file and the server decides with it, so what an administrator ticks is
 * exactly what the account can do.
 *
 * Rules for an account that was set up action by action (`accessSet`):
 *   1. the module must be granted first,
 *   2. then each action on its own; nothing follows from the role,
 *   3. an action only counts together with the right to open its page.
 */
export type ActionKind = 'view' | 'work' | 'approve' | 'remove' | 'setup';
export interface AccessAction { key: Permission; kind: ActionKind; en: string; am: string; needs?: Permission[]; needsAny?: Permission[] }
export interface AccessGroup { key: string; en: string; am: string; off?: boolean; actions: AccessAction[] }
export interface AccessModule { key: string; en: string; am: string; portal?: boolean; groups: AccessGroup[] }

const a = (kind: ActionKind) => (key: Permission, en: string, am: string, extra: Partial<AccessAction> = {}): AccessAction => ({ key, kind, en, am, ...extra });
const view = a('view'), work = a('work'), approve = a('approve'), remove = a('remove'), setup = a('setup');
/** The first action of a group opens its page; the others need it. */
const group = (key: string, en: string, am: string, actions: AccessAction[], off = false): AccessGroup => ({
  key, en, am, ...(off ? { off } : {}),
  actions: actions.map((x, i) => (i === 0 || x.needsAny || actions[0].kind !== 'view' ? x : { ...x, needs: [actions[0].key, ...(x.needs ?? [])] })),
});

export const ACCESS_CATALOG: AccessModule[] = [
  { key: 'hr', en: 'HR & People', am: 'የሰው ኃይል', groups: [
    group('employees', 'Employees', 'ሰራተኞች', [
      view(P.EMPLOYEE_READ, 'View employees', 'ሰራተኞችን ማየት'),
      work(P.EMPLOYEE_CREATE, 'Add an employee', 'ሰራተኛ መጨመር'),
      work(P.GUARD_REGISTER, 'Register a guard', 'ጠባቂ መመዝገብ'),
      work(P.EMPLOYEE_UPDATE, 'Edit details and files', 'መረጃ እና ሰነድ ማስተካከል'),
      work(P.EMPLOYEE_STATUS, 'Change status (leave, suspend, end work)', 'ሁኔታ መቀየር (ፈቃድ፣ እገዳ፣ ስራ ማቋረጥ)'),
      work(P.EMPLOYEE_IMPORT, 'Import from Excel', 'ከኤክሴል ማስገባት'),
      work(P.EMPLOYEE_EXPORT, 'Export the list', 'ዝርዝሩን ማውረድ'),
      remove(P.EMPLOYEE_DELETE, 'Delete an employee', 'ሰራተኛ መሰረዝ'),
    ]),
    group('contracts', 'Contracts and salaries', 'ውል እና ደመወዝ', [
      view(P.CONTRACT_READ, 'View contracts and salaries', 'ውል እና ደመወዝ ማየት', { needs: [P.EMPLOYEE_READ] }),
      work(P.CONTRACT_CREATE, 'Create a contract', 'ውል መፍጠር'),
      work(P.CONTRACT_UPDATE, 'Edit a contract or salary', 'ውል ወይም ደመወዝ ማስተካከል'),
      work(P.CONTRACT_EXPORT, 'Export contracts', 'ውሎችን ማውረድ'),
      remove(P.CONTRACT_DELETE, 'Delete a contract', 'ውል መሰረዝ'),
    ]),
    group('guarantors', 'Guarantors', 'ዋሶች', [
      view(P.GUARANTOR_READ, 'View guarantors', 'ዋሶችን ማየት', { needs: [P.EMPLOYEE_READ] }),
      work(P.GUARANTOR_MANAGE, 'Add or edit a guarantor', 'ዋስ መጨመር ወይም ማስተካከል'),
      approve(P.GUARANTOR_VERIFY, 'Verify a guarantor', 'ዋስ ማረጋገጥ'),
      approve(P.GUARANTOR_REJECT, 'Reject a guarantor', 'ዋስ ውድቅ ማድረግ'),
      remove(P.GUARANTOR_DELETE, 'Delete a guarantor', 'ዋስ መሰረዝ'),
    ]),
    group('recruitment', 'Recruitment', 'ቅጥር', [
      view(P.CANDIDATE_READ, 'View candidates', 'አመልካቾችን ማየት'),
      work(P.CANDIDATE_MANAGE, 'Add, move or reject a candidate', 'አመልካች መጨመር፣ ማሳለፍ ወይም ውድቅ ማድረግ'),
    ]),
    group('performance', 'Performance reviews', 'የስራ አፈጻጸም', [
      view(P.PERFORMANCE_READ, 'View reviews', 'ግምገማ ማየት', { needs: [P.EMPLOYEE_READ] }),
      work(P.PERFORMANCE_MANAGE, 'Write a review', 'ግምገማ መጻፍ'),
    ]),
    group('organization', 'Departments, positions and pay grades', 'ክፍሎች፣ የስራ መደቦች እና የደመወዝ እርከን', [
      view(P.ORGANIZATION_READ, 'View departments and positions', 'ክፍሎችን እና መደቦችን ማየት'),
      work(P.ORGANIZATION_MANAGE, 'Add or edit', 'መጨመር ወይም ማስተካከል'),
      remove(P.ORGANIZATION_DELETE, 'Delete', 'መሰረዝ'),
    ]),
    group('staff-attendance', 'Staff attendance', 'የቢሮ ሰራተኞች ክትትል', [
      view(P.STAFF_ATTENDANCE_READ, 'View staff attendance', 'የቢሮ ሰራተኞች ክትትል ማየት'),
      work(P.STAFF_ATTENDANCE_MANAGE, 'Record staff attendance', 'የቢሮ ሰራተኞች ክትትል መመዝገብ'),
    ], true),
  ] },

  { key: 'company', en: 'Companies & Sites', am: 'ኩባንያዎች እና ሳይቶች', groups: [
    group('companies', 'Companies', 'ኩባንያዎች', [
      view(P.COMPANY_READ, 'View companies', 'ኩባንያዎችን ማየት'),
      work(P.COMPANY_CREATE, 'Add a company', 'ኩባንያ መጨመር'),
      work(P.COMPANY_UPDATE, 'Edit a company', 'ኩባንያ ማስተካከል'),
      remove(P.COMPANY_DELETE, 'Deactivate or reactivate a company', 'ኩባንያ ማገድ ወይም መልሶ መክፈት'),
    ]),
    group('sites', 'Sites', 'ሳይቶች', [
      view(P.SITE_READ, 'View sites, prices and QR codes', 'ሳይቶችን፣ ዋጋን እና QR ኮዶችን ማየት'),
      work(P.SITE_CREATE, 'Add a site', 'ሳይት መጨመር'),
      work(P.SITE_UPDATE, 'Edit a site and its price', 'ሳይት እና ዋጋውን ማስተካከል'),
      work(P.SITE_NOTE, 'Write site notes', 'የሳይት ማስታወሻ መጻፍ'),
      remove(P.SITE_DELETE, 'Deactivate or reactivate a site', 'ሳይት ማገድ ወይም መልሶ መክፈት'),
      remove(P.SITE_ERASE, 'Delete a site for good', 'ሳይት ሙሉ በሙሉ መሰረዝ'),
    ]),
  ] },

  { key: 'operations', en: 'Operations', am: 'ኦፕሬሽን', groups: [
    group('guards', 'Guards and their sites', 'ጠባቂዎች እና ሳይታቸው', [
      view(P.GUARD_READ, 'View guards and where they work', 'ጠባቂዎችን እና የሚሰሩበትን ማየት'),
      work(P.GUARD_ASSIGN_SITE, 'Assign, move or remove guards at a site', 'ጠባቂ ሳይት ላይ መመደብ፣ ማዛወር ወይም ማንሳት'),
    ]),
    group('attendance', 'Guard attendance', 'የጠባቂዎች ክትትል', [
      view(P.GUARD_ATTENDANCE_READ, 'View attendance', 'ክትትል ማየት'),
      work(P.GUARD_ATTENDANCE_MANAGE, 'Record daily attendance', 'ዕለታዊ ክትትል መመዝገብ'),
      work(P.GUARD_ATTENDANCE_MONTHLY, 'Save the monthly hours sheet', 'የወር ሰዓት ሉህ ማስቀመጥ'),
      work(P.GUARD_ATTENDANCE_FUTURE, 'Record days ahead of today', 'ከዛሬ በኋላ ያሉ ቀናትን መመዝገብ'),
      remove(P.GUARD_ATTENDANCE_VOID, 'Cancel an attendance record', 'የክትትል መዝገብ መሰረዝ'),
    ]),
    group('rotations', 'Rotations', 'ሽክርክሪት', [
      view(P.ROTATION_READ, 'View rotations', 'ሽክርክሪት ማየት'),
      work(P.ROTATION_MANAGE, 'Create or edit a rotation', 'ሽክርክሪት መፍጠር ወይም ማስተካከል'),
      work(P.ROTATION_GENERATE, 'Generate the schedule', 'መርሐ ግብር ማመንጨት'),
      work(P.ROTATION_MOVE, 'Move guards and cover leave', 'ጠባቂ ማዛወር እና ፈቃድ መሸፈን'),
      approve(P.ROTATION_APPROVE, 'Approve a schedule', 'መርሐ ግብር ማጽደቅ'),
      approve(P.ROTATION_PUBLISH, 'Publish a schedule', 'መርሐ ግብር ማውጣት'),
      approve(P.ROTATION_OVERRIDE, 'Move a guard against the rules', 'ከደንቡ ውጭ ጠባቂ ማዛወር'),
      work(P.ROTATION_RUN, 'Start, pause, finish or cancel', 'ማስጀመር፣ ማቆም፣ መጨረስ ወይም መሰረዝ'),
      remove(P.ROTATION_DELETE, 'Delete a rotation', 'ሽክርክሪት መሰረዝ'),
    ]),
    group('handovers', 'New sites from Sales', 'ከሽያጭ የሚመጡ አዲስ ሳይቶች', [
      approve(P.CRM_HANDOVER, 'Accept a handover, send it back or finish it', 'ርክክብ መቀበል፣ መመለስ ወይም መጨረስ', { needs: [P.SITE_CREATE] }),
    ]),
    group('sos', 'Emergency alerts (SOS)', 'የአደጋ ጊዜ ጥሪ', [
      view(P.SOS_READ, 'View alerts', 'ጥሪዎችን ማየት'),
      work(P.SOS_MANAGE, 'Answer and close alerts', 'ጥሪ መመለስ እና መዝጋት'),
    ], true),
  ] },

  { key: 'payroll', en: 'Payroll', am: 'ደመወዝ', groups: [
    group('staff-payroll', 'Staff payroll', 'የቢሮ ሰራተኞች ደመወዝ', [
      view(P.OFFICE_PAYROLL_READ, 'View staff payroll and payslips', 'ደመወዝ እና የክፍያ ደረሰኝ ማየት'),
      work(P.OFFICE_PAYROLL_CALCULATE, 'Calculate and recalculate', 'ማስላት እና እንደገና ማስላት'),
      work(P.OFFICE_PAYROLL_SUBMIT, 'Submit for approval', 'ለማጽደቅ ማቅረብ'),
      approve(P.OFFICE_PAYROLL_CHECK, 'Check', 'ማረጋገጥ'),
      approve(P.OFFICE_PAYROLL_APPROVE, 'Approve', 'ማጽደቅ'),
      approve(P.OFFICE_PAYROLL_RETURN, 'Return for correction', 'ለማስተካከል መመለስ'),
      approve(P.OFFICE_PAYROLL_PAY, 'Mark as paid', 'ተከፍሏል ብሎ መመዝገብ'),
      work(P.OFFICE_PAYROLL_ENTER_OT, 'Enter overtime', 'ትርፍ ሰዓት ማስገባት'),
      work(P.OFFICE_PAYROLL_BONUS, 'Enter bonuses', 'ቦነስ ማስገባት'),
      work(P.OFFICE_PAYROLL_EXPORT, 'Download bank, tax and pension files', 'የባንክ፣ የግብር እና የጡረታ ፋይል ማውረድ'),
      setup(P.OFFICE_PAYROLL_RATES, 'Change staff payroll settings', 'የደመወዝ ቅንብር መቀየር'),
    ]),
    group('guard-payroll', 'Guard payroll', 'የጠባቂዎች ደመወዝ', [
      view(P.GUARD_PAYROLL_READ, 'View guard payroll and payslips', 'ደመወዝ እና የክፍያ ደረሰኝ ማየት'),
      work(P.GUARD_PAYROLL_CALCULATE, 'Calculate and recalculate', 'ማስላት እና እንደገና ማስላት'),
      work(P.GUARD_PAYROLL_SUBMIT, 'Submit for approval', 'ለማጽደቅ ማቅረብ'),
      approve(P.GUARD_PAYROLL_CHECK, 'Check', 'ማረጋገጥ'),
      approve(P.GUARD_PAYROLL_APPROVE, 'Approve', 'ማጽደቅ'),
      approve(P.GUARD_PAYROLL_RETURN, 'Return for correction', 'ለማስተካከል መመለስ'),
      approve(P.GUARD_PAYROLL_PAY, 'Mark as paid', 'ተከፍሏል ብሎ መመዝገብ'),
      work(P.GUARD_PAYROLL_EXPORT, 'Download bank, tax and pension files', 'የባንክ፣ የግብር እና የጡረታ ፋይል ማውረድ'),
      setup(P.GUARD_PAYROLL_SITE_RATES, 'Set pay rates per site', 'የሳይት ክፍያ መጠን መወሰን'),
      setup(P.GUARD_PAYROLL_RATES, 'Change guard payroll settings', 'የደመወዝ ቅንብር መቀየር'),
      remove(P.GUARD_PAYROLL_DELETE, 'Delete a calculation', 'የተሰላ ደመወዝ መሰረዝ'),
    ]),
    group('payroll-shared', 'Used by both payrolls', 'ለሁለቱም ደመወዝ', [
      work(P.PAYROLL_DEDUCTION, 'Enter loans and deductions', 'ብድር እና ተቀናሽ ማስገባት', { needsAny: [P.OFFICE_PAYROLL_READ, P.GUARD_PAYROLL_READ] }),
      setup(P.PAYROLL_TAX, 'Change tax and pension tables', 'የግብር እና የጡረታ ሠንጠረዥ መቀየር', { needsAny: [P.OFFICE_PAYROLL_READ, P.GUARD_PAYROLL_READ] }),
    ]),
  ] },

  { key: 'procurement', en: 'Purchasing', am: 'ግዢ', groups: [
    group('orders', 'Quotations and orders', 'የዋጋ ጥያቄ እና የግዢ ትዕዛዝ', [
      view(P.PURCHASE_READ, 'View purchasing', 'ግዢ ማየት'),
      work(P.PURCHASE_CREATE, 'Create a quotation request or order', 'የዋጋ ጥያቄ ወይም ትዕዛዝ መፍጠር'),
      work(P.PURCHASE_UPDATE, 'Edit a quotation request or order', 'የዋጋ ጥያቄ ወይም ትዕዛዝ ማስተካከል'),
      work(P.PURCHASE_SUBMIT, 'Submit for approval', 'ለማጽደቅ ማቅረብ'),
      approve(P.PURCHASE_APPROVE, 'Approve or reject', 'ማጽደቅ ወይም ውድቅ ማድረግ'),
      work(P.PURCHASE_SEND, 'Send to the supplier', 'ለአቅራቢ መላክ'),
      work(P.PURCHASE_QUOTE, 'Record a supplier price', 'የአቅራቢ ዋጋ መመዝገብ'),
      work(P.PURCHASE_REVISE, 'Revise an order', 'ትዕዛዝ መከለስ'),
      work(P.PURCHASE_CONVERT, 'Turn a quotation into an order', 'የዋጋ ጥያቄን ወደ ትዕዛዝ መቀየር'),
      work(P.GRN_MANAGE, 'Receive goods', 'ዕቃ መረከብ'),
    ]),
    group('bills', 'Supplier bills', 'የአቅራቢ ሂሳብ', [
      work(P.BILL_CREATE, 'Enter a bill', 'ሂሳብ ማስገባት', { needs: [P.PURCHASE_READ] }),
      approve(P.BILL_POST, 'Post a bill', 'ሂሳብ ማጽናት', { needs: [P.PURCHASE_READ] }),
      approve(P.BILL_PAY, 'Record a payment', 'ክፍያ መመዝገብ', { needs: [P.PURCHASE_READ] }),
    ]),
    group('suppliers', 'Suppliers', 'አቅራቢዎች', [
      view(P.CONTACT_READ, 'View suppliers', 'አቅራቢዎችን ማየት'),
      work(P.CONTACT_MANAGE, 'Add or edit a supplier', 'አቅራቢ መጨመር ወይም ማስተካከል'),
      remove(P.CONTACT_DELETE, 'Delete a supplier', 'አቅራቢ መሰረዝ'),
    ]),
    group('products', 'Products', 'ዕቃዎች', [
      view(P.PRODUCT_READ, 'View products', 'ዕቃዎችን ማየት'),
      work(P.PRODUCT_MANAGE, 'Add or edit a product', 'ዕቃ መጨመር ወይም ማስተካከል'),
      remove(P.PRODUCT_DELETE, 'Delete a product', 'ዕቃ መሰረዝ'),
    ]),
    group('purchase-settings', 'Purchasing settings', 'የግዢ ቅንብር', [
      setup(P.PURCHASE_SETTINGS, 'Change purchasing settings', 'የግዢ ቅንብር መቀየር', { needs: [P.PURCHASE_READ] }),
    ]),
  ] },

  { key: 'fleet', en: 'Fleet', am: 'ተሽከርካሪዎች', groups: [
    group('vehicles', 'Vehicles', 'ተሽከርካሪዎች', [
      view(P.FLEET_READ, 'View vehicles, drivers and fuel', 'ተሽከርካሪ፣ አሽከርካሪ እና ነዳጅ ማየት'),
      work(P.FLEET_MANAGE, 'Add or edit a vehicle', 'ተሽከርካሪ መጨመር ወይም ማስተካከል'),
      work(P.FLEET_DRIVER, 'Add or edit a driver', 'አሽከርካሪ መጨመር ወይም ማስተካከል'),
      work(P.FLEET_ASSIGN, 'Assign a vehicle to a driver', 'ተሽከርካሪ ለአሽከርካሪ መመደብ'),
      work(P.FLEET_MAINTENANCE, 'Record maintenance', 'ጥገና መመዝገብ'),
      work(P.FLEET_DOCUMENT, 'Add or remove vehicle documents', 'የተሽከርካሪ ሰነድ መጨመር ወይም ማንሳት'),
    ]),
    group('fuel', 'Fuel', 'ነዳጅ', [
      work(P.FLEET_FUEL_MANAGE, 'Enter and submit fuel', 'ነዳጅ መመዝገብ እና ማቅረብ', { needs: [P.FLEET_READ] }),
      work(P.FLEET_FUEL_OVERRIDE, 'Change the driver on a fuel entry', 'በነዳጅ መዝገብ ላይ አሽከርካሪ መቀየር', { needs: [P.FLEET_READ, P.FLEET_FUEL_MANAGE] }),
      approve(P.FLEET_FUEL_APPROVE, 'Approve or reject fuel, review warnings', 'ነዳጅ ማጽደቅ ወይም ውድቅ ማድረግ፣ ማስጠንቀቂያ መመርመር', { needs: [P.FLEET_READ] }),
      remove(P.FLEET_FUEL_DELETE, 'Delete a fuel entry', 'የነዳጅ መዝገብ መሰረዝ', { needs: [P.FLEET_READ] }),
      setup(P.FLEET_SETTINGS_MANAGE, 'Change fuel prices and settings', 'የነዳጅ ዋጋ እና ቅንብር መቀየር', { needs: [P.FLEET_READ] }),
    ]),
  ] },

  { key: 'marketing', en: 'Proforma', am: 'ፕሮፎርማ', groups: [
    group('proforma', 'Proformas', 'ፕሮፎርማ', [
      view(P.SERVICE_READ, 'View proformas, clients and prices', 'ፕሮፎርማ፣ ደንበኞች እና ዋጋ ማየት'),
      work(P.PROFORMA_WRITE, 'Create or edit a proforma', 'ፕሮፎርማ መፍጠር ወይም ማስተካከል'),
      approve(P.PROFORMA_ISSUE, 'Approve and issue a proforma', 'ፕሮፎርማ ማጽደቅ እና ማውጣት'),
      approve(P.PROFORMA_DISCOUNT, 'Approve a discount', 'ቅናሽ ማጽደቅ'),
      work(P.PROFORMA_STATUS, 'Record the client\'s answer', 'የደንበኛ ምላሽ መመዝገብ'),
      work(P.PROFORMA_CLIENT, 'Add or edit clients and their sites', 'ደንበኛ እና ሳይቱን መጨመር ወይም ማስተካከል'),
      setup(P.PROFORMA_ROLE, 'Change service roles and prices', 'የአገልግሎት አይነት እና ዋጋ መቀየር'),
    ]),
  ] },

  { key: 'crm', en: 'Sales & CRM', am: 'ሽያጭ እና ደንበኞች', groups: [
    group('crm', 'Sales & CRM', 'ሽያጭ እና ደንበኞች', [
      view(P.CRM_READ, 'View clients and their own deals', 'ደንበኞችን እና የራስን ስምምነቶች ማየት'),
      view(P.CRM_TEAM, 'View the deals of the whole team', 'የመላ ቡድኑን ስምምነቶች ማየት'),
      view(P.CRM_MARGIN, 'View our costs and margins', 'ወጪ እና ትርፍ ማየት'),
      work(P.CRM_WRITE, 'Add or edit clients, contacts and notes', 'ደንበኛ፣ ተጠሪ እና ማስታወሻ መጨመር ወይም ማስተካከል'),
      work(P.CRM_DEAL, 'Create, edit and move their own deals', 'የራስን ስምምነት መፍጠር፣ ማስተካከል እና ማሳለፍ'),
      work(P.CRM_SURVEY, 'Plan and write site surveys', 'የቦታ ጥናት ማቀድ እና መጻፍ'),
      approve(P.CRM_SURVEY_APPROVE, 'Approve a survey report', 'የቦታ ጥናት ሪፖርት ማጽደቅ'),
      approve(P.CRM_ASSIGN, 'Change anyone\'s deal, give it to somebody else, allow an exception', 'የማንንም ስምምነት መቀየር፣ ለሌላ መስጠት፣ ልዩ ፈቃድ መስጠት'),
      approve(P.CRM_CLOSE, 'Mark a deal won or lost', 'ስምምነት አሸነፈ ወይም ተሸነፈ ማለት'),
      approve(P.CRM_HANDOFF, 'Send a won deal to Operations', 'ያሸነፈ ስምምነት ለኦፕሬሽን መላክ'),
      approve(P.CRM_AGENT, 'Run and approve suggested actions', 'የቀረቡ እርምጃዎችን ማስኬድ እና ማጽደቅ'),
      remove(P.CRM_ARCHIVE, 'Merge or archive clients and deals', 'ደንበኛ እና ስምምነት ማዋሃድ ወይም ማስቀመጥ'),
      setup(P.CRM_SETTINGS, 'Change CRM settings and rules', 'የሽያጭ ቅንብር እና ደንብ መቀየር'),
    ]),
    group('crm-tenders', 'Tenders', 'ጨረታ', [
      work(P.CRM_TENDER, 'Add and prepare tenders', 'ጨረታ መጨመር እና ማዘጋጀት', { needs: [P.CRM_READ] }),
      approve(P.CRM_TENDER_APPROVE, 'Decide go or no-go and approve a bid', 'መሳተፍን መወሰን እና የጨረታ ሰነድ ማጽደቅ', { needs: [P.CRM_READ] }),
    ]),
    group('crm-contracts', 'Agreements', 'ውሎች', [
      view(P.CRM_CONTRACT_READ, 'View client agreements', 'የደንበኛ ውሎችን ማየት', { needs: [P.CRM_READ] }),
      work(P.CRM_CONTRACT, 'Prepare and renew agreements', 'ውል ማዘጋጀት እና ማደስ'),
      approve(P.CRM_CONTRACT_APPROVE, 'Approve, sign off, change or end an agreement', 'ውል ማጽደቅ፣ ፊርማ መመዝገብ፣ መቀየር ወይም ማቋረጥ'),
    ]),
    group('crm-email', 'Email to clients', 'ለደንበኞች ኢሜይል', [
      work(P.CRM_EMAIL, 'Write and send an email to one person', 'ለአንድ ሰው ኢሜይል መጻፍ እና መላክ', { needs: [P.CRM_READ] }),
      work(P.CRM_CAMPAIGN, 'Prepare campaigns, templates and groups', 'ዘመቻ፣ ቅጽ እና ቡድን ማዘጋጀት', { needs: [P.CRM_READ] }),
      approve(P.CRM_CAMPAIGN_APPROVE, 'Approve and send a campaign', 'ዘመቻ ማጽደቅ እና መላክ', { needs: [P.CRM_READ] }),
    ]),
    group('crm-reports', 'Sales reports', 'የሽያጭ ሪፖርት', [
      view(P.CRM_REPORT, 'Open the sales reports', 'የሽያጭ ሪፖርት መክፈት', { needs: [P.CRM_READ] }),
      view(P.CRM_CONFIDENTIAL, 'View confidential complaints and site security details', 'ምስጢራዊ ቅሬታ እና የቦታ ደህንነት ዝርዝር ማየት', { needsAny: [P.CRM_READ] }),
      work(P.CRM_EXPORT, 'Download lists and reports to Excel', 'ዝርዝር እና ሪፖርት ወደ ኤክሴል ማውረድ', { needsAny: [P.CRM_READ] }),
    ]),
  ] },

  { key: 'reports', en: 'Reports', am: 'ሪፖርቶች', groups: [
    group('reports', 'Reports', 'ሪፖርቶች', [
      view(P.REPORT_READ, 'Open the Reports page', 'የሪፖርት ገጽ መክፈት'),
      view(P.REPORT_HR, 'HR report', 'የሰው ኃይል ሪፖርት'),
      view(P.REPORT_SITES, 'Sites report', 'የሳይቶች ሪፖርት'),
      view(P.REPORT_GUARDS, 'Guards report', 'የጠባቂዎች ሪፖርት'),
      view(P.REPORT_GUARD_ATTENDANCE, 'Guard attendance report', 'የጠባቂዎች ክትትል ሪፖርት'),
      view(P.REPORT_STAFF_ATTENDANCE, 'Staff attendance report', 'የቢሮ ሰራተኞች ክትትል ሪፖርት'),
      view(P.REPORT_PAYROLL, 'Payroll report', 'የደመወዝ ሪፖርት'),
    ]),
  ] },

  { key: 'assistant', en: 'Ask Vital', am: 'ቪታልን ይጠይቁ', groups: [
    group('assistant', 'What Ask Vital may answer about', 'ቪታል ስለ ምን እንዲመልስ', [
      view(P.ASSISTANT_USE, 'Use Ask Vital', 'ቪታልን መጠየቅ'),
      view(P.ASSISTANT_PEOPLE, 'People: employees, guards, guarantors, candidates', 'ሰዎች፡ ሰራተኞች፣ ጠባቂዎች፣ ዋሶች፣ አመልካቾች'),
      view(P.ASSISTANT_CONTRACTS, 'Contracts and salaries', 'ውል እና ደመወዝ መጠን', { needs: [P.ASSISTANT_PEOPLE] }),
      view(P.ASSISTANT_SITES, 'Companies and sites', 'ኩባንያዎች እና ሳይቶች'),
      view(P.ASSISTANT_ATTENDANCE, 'Attendance, rotations and alerts', 'ክትትል፣ ሽክርክሪት እና ጥሪዎች', { needs: [P.ASSISTANT_PEOPLE, P.ASSISTANT_SITES] }),
      view(P.ASSISTANT_PAYROLL, 'Payroll', 'ደመወዝ', { needs: [P.ASSISTANT_PEOPLE, P.ASSISTANT_SITES] }),
      view(P.ASSISTANT_PURCHASING, 'Purchasing', 'ግዢ'),
      view(P.ASSISTANT_FLEET, 'Vehicles and fuel', 'ተሽከርካሪ እና ነዳጅ'),
      view(P.ASSISTANT_SALES, 'Proformas', 'ፕሮፎርማ'),
      view(P.ASSISTANT_ADMIN, 'Accounts and activity log', 'መለያዎች እና የእንቅስቃሴ መዝገብ'),
    ]),
  ] },

  { key: 'administration', en: 'Organization & Accounts', am: 'ድርጅት እና መለያዎች', groups: [
    group('accounts', 'User accounts', 'የተጠቃሚ መለያዎች', [
      view(P.USER_READ, 'View accounts', 'መለያዎችን ማየት'),
      work(P.USER_CREATE, 'Create an account', 'መለያ መፍጠር'),
      work(P.USER_UPDATE, 'Edit name and email', 'ስም እና ኢሜይል ማስተካከል'),
      approve(P.USER_ACCESS, 'Give or take away access', 'ፈቃድ መስጠት ወይም መንሳት'),
      approve(P.USER_STATUS, 'Activate or deactivate', 'ማንቃት ወይም ማገድ'),
      approve(P.USER_PASSWORD, 'Reset a password', 'የይለፍ ቃል መቀየር'),
      remove(P.USER_DELETE, 'Delete an account', 'መለያ መሰረዝ'),
    ]),
    group('system', 'Activity log and system', 'የእንቅስቃሴ መዝገብ እና ስርዓት', [
      view(P.AUDIT_READ, 'View the activity log', 'የእንቅስቃሴ መዝገብ ማየት'),
      { ...view(P.SETTINGS_READ, 'View system settings', 'የስርዓት ቅንብር ማየት'), needsAny: [] },
    ]),
  ] },

  { key: 'portal', en: 'Guard portal', am: 'የጠባቂ ገጽ', portal: true, groups: [
    group('portal', 'What the guard sees about their own work', 'ጠባቂው ስለራሱ ስራ የሚያየው', [
      view(P.PORTAL_VIEW, 'See own profile and sites', 'የራሱን መረጃ እና ሳይት ማየት'),
      view(P.PORTAL_PAY, 'See own payslips', 'የራሱን የክፍያ ደረሰኝ ማየት'),
      work(P.GUARD_ATTENDANCE_SELF, 'Clock in, clock out and scan patrols', 'መግቢያ፣ መውጫ እና ዙር መመዝገብ'),
      work(P.SOS_RAISE, 'Raise an emergency alert', 'የአደጋ ጊዜ ጥሪ ማድረግ'),
    ]),
  ] },
];
for (const m of ACCESS_CATALOG) for (const g of m.groups) for (const x of g.actions) if (x.needsAny && !x.needsAny.length) delete x.needsAny;

export interface IndexedAction extends AccessAction { module: string }
export const ACTIONS = new Map<string, IndexedAction>(
  ACCESS_CATALOG.flatMap((m) => m.groups.flatMap((g) => g.actions.map((x) => [x.key, { ...x, module: m.key }] as [string, IndexedAction]))),
);
export const MODULE_KEYS = new Set(ACCESS_CATALOG.map((m) => m.key));

/**
 * One old permission → the separate actions it used to cover. Only used for
 * accounts that were never set up action by action, so splitting a permission
 * takes nothing away from anybody on the day this is installed.
 */
export const ACCESS_SPLIT: Partial<Record<Permission, Permission[]>> = {
  [P.EMPLOYEE_READ]: [P.EMPLOYEE_EXPORT, P.GUARD_READ],
  [P.EMPLOYEE_CREATE]: [P.EMPLOYEE_IMPORT],
  [P.EMPLOYEE_UPDATE]: [P.EMPLOYEE_STATUS, P.GUARANTOR_REJECT, P.GUARANTOR_DELETE],
  [P.CONTRACT_READ]: [P.CONTRACT_EXPORT],
  [P.CONTRACT_UPDATE]: [P.CONTRACT_DELETE],
  [P.GUARANTOR_MANAGE]: [P.GUARANTOR_VERIFY],
  [P.STAFF_ATTENDANCE_MANAGE]: [P.STAFF_ATTENDANCE_READ],
  [P.ORGANIZATION_MANAGE]: [P.ORGANIZATION_DELETE],
  [P.COMPANY_UPDATE]: [P.COMPANY_DELETE],
  [P.SITE_UPDATE]: [P.SITE_DELETE, P.SITE_ERASE, P.SITE_NOTE],
  [P.GUARD_ATTENDANCE_MANAGE]: [P.GUARD_ATTENDANCE_MONTHLY, P.GUARD_ATTENDANCE_VOID],
  [P.ROTATION_MANAGE]: [P.ROTATION_DELETE, P.ROTATION_MOVE, P.ROTATION_RUN],
  [P.GUARD_PAYROLL_READ]: [P.GUARD_PAYROLL_EXPORT],
  [P.GUARD_PAYROLL_CALCULATE]: [P.GUARD_PAYROLL_SUBMIT, P.GUARD_PAYROLL_DELETE],
  [P.GUARD_PAYROLL_RATES]: [P.GUARD_PAYROLL_SITE_RATES, P.PAYROLL_TAX, P.PAYROLL_DEDUCTION],
  [P.OFFICE_PAYROLL_READ]: [P.OFFICE_PAYROLL_EXPORT],
  [P.OFFICE_PAYROLL_RATES]: [P.OFFICE_PAYROLL_BONUS],
  [P.PURCHASE_CREATE]: [P.PURCHASE_CONVERT],
  [P.PURCHASE_UPDATE]: [P.PURCHASE_SUBMIT, P.PURCHASE_SEND, P.PURCHASE_QUOTE, P.PURCHASE_REVISE],
  [P.BILL_MANAGE]: [P.BILL_CREATE, P.BILL_POST, P.BILL_PAY],
  [P.SETTINGS_UPDATE]: [P.PURCHASE_SETTINGS],
  [P.CONTACT_MANAGE]: [P.CONTACT_DELETE],
  [P.PRODUCT_MANAGE]: [P.PRODUCT_DELETE],
  [P.FLEET_MANAGE]: [P.FLEET_DRIVER, P.FLEET_MAINTENANCE, P.FLEET_DOCUMENT, P.FLEET_FUEL_MANAGE, P.FLEET_FUEL_DELETE, P.FLEET_FUEL_APPROVE, P.FLEET_FUEL_OVERRIDE, P.FLEET_SETTINGS_MANAGE],
  [P.FLEET_FUEL_MANAGE]: [P.FLEET_FUEL_DELETE],
  [P.SERVICE_MANAGE]: [P.PROFORMA_CLIENT, P.PROFORMA_ROLE, P.PROFORMA_WRITE, P.PROFORMA_STATUS],
  [P.PROFORMA_ISSUE]: [P.PROFORMA_CLIENT, P.PROFORMA_ROLE, P.PROFORMA_WRITE, P.PROFORMA_STATUS],
  // Margins, confidential notes and every approval below are never part of an older, wider permission.
  [P.CRM_READ]: [P.CRM_TEAM, P.CRM_REPORT, P.CRM_CONTRACT_READ],
  [P.CRM_WRITE]: [P.CRM_DEAL, P.CRM_CLOSE, P.CRM_HANDOFF, P.CRM_AGENT, P.CRM_SURVEY, P.CRM_TENDER, P.CRM_CONTRACT, P.CRM_EMAIL, P.CRM_CAMPAIGN, P.CRM_EXPORT],
  [P.CRM_MANAGE]: [P.CRM_ARCHIVE, P.CRM_SETTINGS, P.CRM_ASSIGN, P.CRM_SURVEY_APPROVE],
  // Whoever could already create a site may receive one from Sales.
  [P.SITE_CREATE]: [P.CRM_HANDOVER],
  [P.USER_UPDATE]: [P.USER_ACCESS, P.USER_STATUS, P.USER_PASSWORD],
};

/** Names a page needs for its pick lists, without the register behind them. */
const LOOKUPS: Partial<Record<Permission, Permission[]>> = {
  [P.EMPLOYEE_READ]: [P.LOOKUP_ORGANIZATION, P.LOOKUP_SITES, P.LOOKUP_COMPANIES],
  [P.CONTRACT_READ]: [P.LOOKUP_EMPLOYEES, P.LOOKUP_ORGANIZATION],
  [P.GUARANTOR_READ]: [P.LOOKUP_EMPLOYEES],
  [P.PERFORMANCE_READ]: [P.LOOKUP_EMPLOYEES],
  [P.ORGANIZATION_READ]: [P.LOOKUP_SITES],
  [P.SITE_READ]: [P.LOOKUP_COMPANIES],
  [P.GUARD_READ]: [P.LOOKUP_SITES],
  [P.GUARD_ASSIGN_SITE]: [P.LOOKUP_GUARDS, P.LOOKUP_SITES],
  [P.GUARD_ATTENDANCE_READ]: [P.LOOKUP_SITES],
  [P.ROTATION_READ]: [P.LOOKUP_SITES, P.LOOKUP_GUARDS],
  [P.GUARD_PAYROLL_READ]: [P.LOOKUP_SITES, P.LOOKUP_EMPLOYEES],
  [P.OFFICE_PAYROLL_READ]: [P.LOOKUP_EMPLOYEES],
  [P.PURCHASE_READ]: [P.LOOKUP_SITES],
  [P.REPORT_READ]: [P.LOOKUP_SITES],
  [P.USER_CREATE]: [P.LOOKUP_GUARDS],
};
export function withLookups(set: Set<Permission>): void {
  for (const p of [...set]) LOOKUPS[p]?.forEach((x) => set.add(x));
}

/** What Ask Vital may read for an account set up action by action. */
export const ASSISTANT_TOPICS: Partial<Record<Permission, string[]>> = {
  [P.ASSISTANT_PEOPLE]: ['employees', 'guardprofiles', 'primarysiteassignments', 'guarantors', 'candidates', 'performances', 'positions', 'departments'],
  [P.ASSISTANT_CONTRACTS]: ['contracts', 'salary_history', 'paygrades'],
  [P.ASSISTANT_SITES]: ['companies', 'sites', 'sitenotes', 'site_price_history', 'serviceroles', 'primarysiteassignments'],
  [P.ASSISTANT_ATTENDANCE]: ['guardattendancerecords', 'guardshifts', 'guardpatrolscans', 'guardmonthlyhours', 'shiftassignments', 'shifttemplates', 'staff_attendance_v2', 'rotations', 'rotationassignments', 'sosalerts'],
  [P.ASSISTANT_PAYROLL]: ['guardpayrollrecords', 'guardpayrollruns', 'guardpayrollconfigs', 'guardsitecompensations', 'staffpayrollrecords', 'staffpayrollruns', 'staffbonus', 'staffovertimeentries', 'taxbrackets', 'pensionrules', 'employeedeductions'],
  [P.ASSISTANT_PURCHASING]: ['products', 'rfqs', 'purchaseorders', 'goodsreceipts', 'contacts', 'purchasesettings', 'supplierinvoices', 'journalentries'],
  [P.ASSISTANT_FLEET]: ['vehicles', 'drivers', 'vehicleassignments', 'vehicledocuments', 'vehiclemaintenances', 'fuellogs'],
  [P.ASSISTANT_SALES]: ['proformacompanies', 'proformasites', 'proformasequences', 'proformas'],
  [P.ASSISTANT_ADMIN]: ['users', 'auditlogs', 'organizations', 'fileattachments', 'notifications'],
};

const R = UserRole;
/** Which report and which Ask Vital topic each role had before access was set per account. */
const ROLE_TOPICS: Partial<Record<Permission, UserRole[]>> = {
  [P.REPORT_HR]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.CEO],
  [P.REPORT_SITES]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.OPERATIONS, R.CEO],
  [P.REPORT_GUARDS]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.OPERATIONS, R.CEO],
  [P.REPORT_GUARD_ATTENDANCE]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.OPERATIONS, R.CEO],
  [P.REPORT_STAFF_ATTENDANCE]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.CEO],
  [P.REPORT_PAYROLL]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.FINANCE_OFFICER, R.HEAD, R.CEO],
  [P.ASSISTANT_PEOPLE]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.FINANCE_OFFICER, R.OPERATIONS, R.HEAD, R.CEO],
  [P.ASSISTANT_CONTRACTS]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.FINANCE_OFFICER, R.HEAD, R.CEO],
  [P.ASSISTANT_SITES]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.FINANCE_OFFICER, R.OPERATIONS, R.HEAD, R.CEO],
  [P.ASSISTANT_ATTENDANCE]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.HR_ADMIN, R.OPERATIONS, R.HEAD, R.CEO],
  [P.ASSISTANT_PAYROLL]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.FINANCE_OFFICER, R.HEAD, R.CEO],
  [P.ASSISTANT_PURCHASING]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.FINANCE_OFFICER, R.CEO],
  [P.ASSISTANT_FLEET]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.OPERATIONS, R.CEO],
  [P.ASSISTANT_SALES]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.CEO],
  [P.ASSISTANT_ADMIN]: [R.SUPER_ADMIN, R.SYSTEM_ADMIN, R.FINANCE_OFFICER, R.HEAD],
};

/** Everything a guard login may ever hold: their own work, nobody else's. */
export const PORTAL_PERMISSIONS: Permission[] = [P.PORTAL_VIEW, P.PORTAL_PAY, P.GUARD_ATTENDANCE_SELF, P.SOS_RAISE];

/** Adds the separate actions an older, wider permission stands for. */
export function splitOldPermissions(role: UserRole, set: Set<Permission>): void {
  if (role === R.GUARD) {
    // The guard screens only ever showed a guard their own record.
    set.clear();
    PORTAL_PERMISSIONS.forEach((p) => set.add(p));
    return;
  }
  for (const p of [...set]) ACCESS_SPLIT[p]?.forEach((x) => set.add(x));
  for (const [topic, roles] of Object.entries(ROLE_TOPICS) as [Permission, UserRole[]][]) {
    const door = topic.startsWith('report.') ? P.REPORT_READ : P.ASSISTANT_USE;
    if (set.has(door) && roles.includes(role)) set.add(topic);
  }
}

/** Actions a role may never hold, however it is set up. The page shows them locked. */
export function lockedFor(role: UserRole): Set<string> {
  if (role === R.SUPER_ADMIN) return new Set();
  const portal = [...ACTIONS.values()].filter((x) => (x.module === 'portal') !== (role === R.GUARD)).map((x) => x.key as string);
  const denied = (ROLE_MANDATORY_DENIES[role] ?? []).flatMap((p) => [p, ...(ACCESS_SPLIT[p] ?? [])]);
  return new Set([...portal, ...denied]);
}

/** The actions that really count: module granted, not locked, and everything they rest on is there too. */
export function resolveActions(role: UserRole, modules: readonly string[], actions: readonly string[]): Permission[] {
  const granted = new Set(modules), locked = lockedFor(role);
  let kept = [...new Set(actions)].map((k) => ACTIONS.get(k)).filter((x): x is IndexedAction => !!x && granted.has(x.module) && !locked.has(x.key));
  for (;;) {
    const have = new Set<string>(kept.map((x) => x.key));
    const next = kept.filter((x) => (x.needs ?? []).every((n) => have.has(n)) && (!x.needsAny || x.needsAny.some((n) => have.has(n))));
    if (next.length === kept.length) return next.map((x) => x.key);
    kept = next;
  }
}

/** Duties one person should not hold together: preparing something and approving it. */
export const CONFLICTS: { key: string; en: string; am: string; prepare: Permission[]; approve: Permission[] }[] = [
  { key: 'staff-payroll', en: 'staff payroll', am: 'የቢሮ ሰራተኞች ደመወዝ', prepare: [P.OFFICE_PAYROLL_CALCULATE, P.OFFICE_PAYROLL_SUBMIT], approve: [P.OFFICE_PAYROLL_CHECK, P.OFFICE_PAYROLL_APPROVE] },
  { key: 'guard-payroll', en: 'guard payroll', am: 'የጠባቂዎች ደመወዝ', prepare: [P.GUARD_PAYROLL_CALCULATE, P.GUARD_PAYROLL_SUBMIT], approve: [P.GUARD_PAYROLL_CHECK, P.GUARD_PAYROLL_APPROVE] },
  { key: 'purchase', en: 'quotations and orders', am: 'የዋጋ ጥያቄ እና ትዕዛዝ', prepare: [P.PURCHASE_CREATE, P.PURCHASE_SUBMIT], approve: [P.PURCHASE_APPROVE] },
  { key: 'bills', en: 'supplier bills', am: 'የአቅራቢ ሂሳብ', prepare: [P.BILL_CREATE], approve: [P.BILL_PAY] },
  { key: 'fuel', en: 'fuel', am: 'ነዳጅ', prepare: [P.FLEET_FUEL_MANAGE], approve: [P.FLEET_FUEL_APPROVE] },
  { key: 'rotation', en: 'rotations', am: 'ሽክርክሪት', prepare: [P.ROTATION_MANAGE, P.ROTATION_GENERATE], approve: [P.ROTATION_APPROVE] },
  { key: 'proforma', en: 'proformas', am: 'ፕሮፎርማ', prepare: [P.PROFORMA_WRITE], approve: [P.PROFORMA_ISSUE] },
  { key: 'tender', en: 'tenders', am: 'ጨረታ', prepare: [P.CRM_TENDER], approve: [P.CRM_TENDER_APPROVE] },
  { key: 'agreement', en: 'client agreements', am: 'የደንበኛ ውል', prepare: [P.CRM_CONTRACT], approve: [P.CRM_CONTRACT_APPROVE] },
  { key: 'campaign', en: 'email campaigns', am: 'የኢሜይል ዘመቻ', prepare: [P.CRM_CAMPAIGN], approve: [P.CRM_CAMPAIGN_APPROVE] },
];

const ofKind = (kinds: ActionKind[], modules: string[]) => [...ACTIONS.values()].filter((x) => modules.includes(x.module) && kinds.includes(x.kind)).map((x) => x.key);
const READ_AND_ASK = ofKind(['view'], ['reports', 'assistant']);
const BUSINESS = ['hr', 'company', 'operations', 'payroll', 'procurement', 'fleet', 'marketing', 'crm'];
/** Ready-made starting points. The administrator can still change every tick. */
export const PRESETS: { key: string; en: string; am: string; noteEn: string; noteAm: string; actions: Permission[] }[] = [
  { key: 'read-only', en: 'Read only', am: 'ማየት ብቻ', noteEn: 'Sees every module, uses Ask Vital and Reports, changes nothing.', noteAm: 'ሁሉንም ሞጁል ያያል፣ ቪታልን እና ሪፖርትን ይጠቀማል፣ ምንም አይቀይርም።', actions: [...ofKind(['view'], BUSINESS).filter((x) => x !== P.CRM_CONFIDENTIAL), ...READ_AND_ASK] },
  { key: 'reports', en: 'Reports and Ask Vital only', am: 'ሪፖርት እና ቪታል ብቻ', noteEn: 'No module pages, only the reports and the questions.', noteAm: 'የሞጁል ገጾች የሉም፣ ሪፖርት እና ጥያቄ ብቻ።', actions: READ_AND_ASK },
  { key: 'payroll-prepare', en: 'Payroll: prepares', am: 'ደመወዝ፡ አዘጋጅ', noteEn: 'Calculates and submits. Cannot check, approve or pay.', noteAm: 'ያሰላል እና ያቀርባል። ማረጋገጥ፣ ማጽደቅ ወይም መክፈል አይችልም።', actions: [
    P.OFFICE_PAYROLL_READ, P.OFFICE_PAYROLL_CALCULATE, P.OFFICE_PAYROLL_SUBMIT, P.OFFICE_PAYROLL_ENTER_OT, P.OFFICE_PAYROLL_BONUS,
    P.GUARD_PAYROLL_READ, P.GUARD_PAYROLL_CALCULATE, P.GUARD_PAYROLL_SUBMIT, P.PAYROLL_DEDUCTION] },
  { key: 'payroll-approve', en: 'Payroll: approves', am: 'ደመወዝ፡ አጽዳቂ', noteEn: 'Checks, approves or returns what somebody else prepared.', noteAm: 'ሌላ ሰው ያዘጋጀውን ያረጋግጣል፣ ያጸድቃል ወይም ይመልሳል።', actions: [
    P.OFFICE_PAYROLL_READ, P.OFFICE_PAYROLL_CHECK, P.OFFICE_PAYROLL_APPROVE, P.OFFICE_PAYROLL_RETURN,
    P.GUARD_PAYROLL_READ, P.GUARD_PAYROLL_CHECK, P.GUARD_PAYROLL_APPROVE, P.GUARD_PAYROLL_RETURN] },
  { key: 'payroll-pay', en: 'Payroll: pays', am: 'ደመወዝ፡ ከፋይ', noteEn: 'Downloads the bank file and marks approved payroll as paid.', noteAm: 'የባንክ ፋይል ያወርዳል እና የጸደቀ ደመወዝ ተከፍሏል ብሎ ይመዘግባል።', actions: [
    P.OFFICE_PAYROLL_READ, P.OFFICE_PAYROLL_EXPORT, P.OFFICE_PAYROLL_PAY, P.GUARD_PAYROLL_READ, P.GUARD_PAYROLL_EXPORT, P.GUARD_PAYROLL_PAY] },
  { key: 'hr', en: 'HR officer', am: 'የሰው ኃይል ሰራተኛ', noteEn: 'Works on employees, contracts and guarantors. Deletes nothing.', noteAm: 'በሰራተኞች፣ ውል እና ዋሶች ላይ ይሰራል። ምንም አይሰርዝም።', actions: ofKind(['view', 'work'], ['hr']) },
  { key: 'operations', en: 'Operations officer', am: 'የኦፕሬሽን ሰራተኛ', noteEn: 'Assigns guards, records attendance and prepares rotations.', noteAm: 'ጠባቂ ይመድባል፣ ክትትል ይመዘግባል፣ ሽክርክሪት ያዘጋጃል።', actions: [...ofKind(['view', 'work'], ['operations']), P.SITE_READ, P.COMPANY_READ] },
  { key: 'buyer', en: 'Purchasing: prepares', am: 'ግዢ፡ አዘጋጅ', noteEn: 'Prepares quotations and orders. Somebody else approves.', noteAm: 'የዋጋ ጥያቄ እና ትዕዛዝ ያዘጋጃል። ሌላ ሰው ያጸድቃል።', actions: ofKind(['view', 'work'], ['procurement']) },
  { key: 'sales', en: 'Sales officer', am: 'የሽያጭ ሰራተኛ', noteEn: 'Works on clients, their own deals, surveys, tenders and draft proformas. Approves nothing.', noteAm: 'በደንበኞች፣ በራሱ ስምምነቶች፣ ጥናት፣ ጨረታ እና ረቂቅ ፕሮፎርማ ላይ ይሰራል። ምንም አያጸድቅም።',
    actions: [...ofKind(['view', 'work'], ['crm', 'marketing']).filter((x) => ![P.CRM_TEAM, P.CRM_MARGIN, P.CRM_CONFIDENTIAL].includes(x as any)), P.CRM_CLOSE, P.CRM_HANDOFF, P.CRM_AGENT] },
  { key: 'sales-manager', en: 'Sales manager', am: 'የሽያጭ ኃላፊ', noteEn: 'Sees every deal and margin, reassigns work and approves bids, agreements and campaigns.', noteAm: 'ሁሉንም ስምምነት እና ትርፍ ያያል፣ ሥራ ይመድባል፣ ጨረታ፣ ውል እና ዘመቻ ያጸድቃል።',
    actions: [...ofKind(['view', 'approve', 'remove'], ['crm', 'marketing']), P.CRM_WRITE, P.CRM_DEAL, P.CRM_SURVEY, P.CRM_EMAIL, P.CRM_EXPORT, P.PROFORMA_STATUS, P.PROFORMA_CLIENT] },
];

/** Old whole-module switches still understood on accounts not yet set up. */
export const OLD_MODULE_KEYS = new Set(MODULE_ACCESS.map((m) => m.key));

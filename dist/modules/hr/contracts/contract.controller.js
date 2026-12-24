"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ContractController = void 0;
const contract_service_1 = require("./contract.service");
const overviewQuery = (raw) => ({
    page: parseInt(raw.page, 10) || 1,
    limit: parseInt(raw.limit, 10) || 20,
    status: typeof raw.status === 'string' && raw.status ? raw.status : undefined,
    noContract: raw.noContract === 'true',
    contractType: typeof raw.contractType === 'string' && raw.contractType ? raw.contractType : undefined,
    category: typeof raw.category === 'string' && raw.category ? raw.category : undefined,
    employeeStatus: typeof raw.employeeStatus === 'string' && raw.employeeStatus ? raw.employeeStatus : undefined,
    department: typeof raw.department === 'string' && raw.department ? raw.department : undefined,
    position: typeof raw.position === 'string' && raw.position ? raw.position : undefined,
    search: typeof raw.search === 'string' && raw.search.trim() ? raw.search.trim() : undefined,
    startFrom: typeof raw.startFrom === 'string' && raw.startFrom ? raw.startFrom : undefined,
    startTo: typeof raw.startTo === 'string' && raw.startTo ? raw.startTo : undefined,
    endFrom: typeof raw.endFrom === 'string' && raw.endFrom ? raw.endFrom : undefined,
    endTo: typeof raw.endTo === 'string' && raw.endTo ? raw.endTo : undefined,
    expiryWindow: raw.expiryWindow ? parseInt(raw.expiryWindow, 10) : undefined,
    pensionEnrolled: raw.pensionEnrolled === 'true' ? true : raw.pensionEnrolled === 'false' ? false : undefined,
    minSalary: raw.minSalary !== undefined && raw.minSalary !== '' ? Number(raw.minSalary) : undefined,
    maxSalary: raw.maxSalary !== undefined && raw.maxSalary !== '' ? Number(raw.maxSalary) : undefined,
    incomplete: raw.incomplete === 'true',
    sortBy: typeof raw.sortBy === 'string' ? raw.sortBy : undefined,
    sortOrder: raw.sortOrder === 'asc' ? 'asc' : raw.sortOrder === 'desc' ? 'desc' : undefined,
});
const csvCell = (value) => {
    const text = String(value ?? '');
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
};
const contractFilters = (query) => Object.fromEntries(Object.entries(query).filter(([key, value]) => !['page', 'limit', 'sortBy', 'sortOrder'].includes(key) && value !== undefined && value !== false && value !== ''));
class ContractController {
    static async getByEmployee(req, res, next) {
        try {
            const contract = await contract_service_1.ContractService.getByEmployeeId(req.params.employeeId);
            res.json({ success: true, data: contract });
        }
        catch (error) {
            next(error);
        }
    }
    static async getSalaryHistory(req, res, next) {
        try {
            const history = await contract_service_1.ContractService.getSalaryHistory(req.params.employeeId);
            res.json({ success: true, data: history });
        }
        catch (error) {
            next(error);
        }
    }
    static async getAll(req, res, next) {
        try {
            const { page, limit, status, search } = req.query;
            const result = await contract_service_1.ContractService.getAll({
                page: parseInt(page, 10) || 1,
                limit: parseInt(limit, 10) || 20,
                status: status,
                search: typeof search === 'string' ? search : undefined,
                contractType: typeof req.query.contractType === 'string' ? req.query.contractType : undefined,
                category: typeof req.query.category === 'string' ? req.query.category : undefined,
                employeeStatus: typeof req.query.employeeStatus === 'string' ? req.query.employeeStatus : undefined,
                department: typeof req.query.department === 'string' ? req.query.department : undefined,
                position: typeof req.query.position === 'string' ? req.query.position : undefined,
                startFrom: typeof req.query.startFrom === 'string' ? req.query.startFrom : undefined,
                startTo: typeof req.query.startTo === 'string' ? req.query.startTo : undefined,
                endFrom: typeof req.query.endFrom === 'string' ? req.query.endFrom : undefined,
                endTo: typeof req.query.endTo === 'string' ? req.query.endTo : undefined,
                expiryWindow: req.query.expiryWindow ? parseInt(req.query.expiryWindow, 10) : undefined,
                pensionEnrolled: typeof req.query.pensionEnrolled === 'string' ? req.query.pensionEnrolled === 'true' : undefined,
                minSalary: req.query.minSalary !== undefined ? Number(req.query.minSalary) : undefined,
                maxSalary: req.query.maxSalary !== undefined ? Number(req.query.maxSalary) : undefined,
                incomplete: req.query.incomplete === 'true',
            });
            res.json({ success: true, ...result });
        }
        catch (error) {
            next(error);
        }
    }
    static async getOverview(req, res, next) {
        try {
            const result = await contract_service_1.ContractService.getOverview(overviewQuery(req.query));
            res.json({ success: true, ...result });
        }
        catch (error) {
            next(error);
        }
    }
    static async exportCsv(req, res, next) {
        try {
            const query = overviewQuery(req.query);
            const rows = [];
            let summary = { total: 0, active: 0, expired: 0, terminated: 0, noContract: 0 };
            for (let page = 1;; page += 1) {
                const result = await contract_service_1.ContractService.getOverview({ ...query, page, limit: 1000 });
                rows.push(...result.data);
                summary = result.summary;
                if (page >= result.pagination.totalPages)
                    break;
            }
            const headers = ['Employee Code', 'Employee Name', 'Category', 'Department', 'Employee Status', 'Contract Type', 'Contract Status', 'Start Date', 'End Date', 'Job Position', 'Pension Enrolled'];
            const lines = [
                ['Contract Register Report'],
                ['Generated', new Date().toISOString()],
                ['Filters', JSON.stringify(contractFilters(query))],
                ['Record Count', rows.length],
                ['Totals', `Active: ${summary.active}; Expired: ${summary.expired}; Terminated: ${summary.terminated}; No contract: ${summary.noContract}`],
                [],
                headers,
                ...rows.map(({ employee: e, contract: c }) => [
                    e?.employeeCode, [e?.firstName, e?.middleName, e?.lastName].filter(Boolean).join(' '), e?.category, e?.department || '', e?.status,
                    c?.contractType || '', c?.status || 'NO_CONTRACT', c?.contractStartDate ? new Date(c.contractStartDate).toISOString().slice(0, 10) : '',
                    c?.contractEndDate ? new Date(c.contractEndDate).toISOString().slice(0, 10) : '', c?.jobPosition || '', c ? (c.pensionEnrolled ? 'Yes' : 'No') : '',
                ]),
            ];
            const csv = lines.map((row) => row.map(csvCell).join(',')).join('\n');
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename=contracts-${new Date().toISOString().slice(0, 10)}.csv`);
            res.setHeader('X-Report-Count', String(rows.length));
            res.send('\uFEFF' + csv);
        }
        catch (error) {
            next(error);
        }
    }
    static async create(req, res, next) {
        try {
            const contract = await contract_service_1.ContractService.create(req.body, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.status(201).json({ success: true, data: contract });
        }
        catch (error) {
            next(error);
        }
    }
    static async update(req, res, next) {
        try {
            const contract = await contract_service_1.ContractService.update(req.params.id, req.body, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.json({ success: true, data: contract });
        }
        catch (error) {
            next(error);
        }
    }
    static async delete(req, res, next) {
        try {
            await contract_service_1.ContractService.delete(req.params.id, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.json({ success: true, message: 'Contract deleted' });
        }
        catch (error) {
            next(error);
        }
    }
}
exports.ContractController = ContractController;
//# sourceMappingURL=contract.controller.js.map
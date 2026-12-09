"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const sos_controller_1 = require("./sos.controller");
const auth_1 = require("../../middleware/auth");
const rbac_1 = require("../../middleware/rbac");
const types_1 = require("../../types");
const router = (0, express_1.Router)();
router.use(auth_1.authenticate);
// Guard portal — only the guard who raised it can read/cancel their alert.
router.post('/', (0, rbac_1.authorize)(types_1.PERMISSIONS.SOS_RAISE), sos_controller_1.SosController.raise);
router.get('/mine', (0, rbac_1.authorize)(types_1.PERMISSIONS.SOS_RAISE), sos_controller_1.SosController.mine);
router.post('/:id/cancel', (0, rbac_1.authorize)(types_1.PERMISSIONS.SOS_RAISE), sos_controller_1.SosController.cancel);
// Operations module — read the console, acknowledge/resolve alerts.
router.get('/summary', (0, rbac_1.authorize)(types_1.PERMISSIONS.SOS_READ), sos_controller_1.SosController.summary);
router.get('/', (0, rbac_1.authorize)(types_1.PERMISSIONS.SOS_READ), sos_controller_1.SosController.list);
router.post('/:id/acknowledge', (0, rbac_1.authorize)(types_1.PERMISSIONS.SOS_MANAGE), sos_controller_1.SosController.acknowledge);
router.post('/:id/resolve', (0, rbac_1.authorize)(types_1.PERMISSIONS.SOS_MANAGE), sos_controller_1.SosController.resolve);
exports.default = router;
//# sourceMappingURL=sos.routes.js.map
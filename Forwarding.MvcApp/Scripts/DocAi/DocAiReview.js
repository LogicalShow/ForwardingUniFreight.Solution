// Server-backed review screens. Server text is rendered only through DocAiExtract_Node/textContent.
var DocAiReview_Steps = [
    // Every step is matched by the review service (ResolveReferences with its stepKey), in the service's order. Each of
    // these steps has one lookup (lookupKey), so one match to choose and one selection to save;
    // "Search all" uses SearchCustomers (with the step's lookupKey) or SearchPorts.
    { key: "shipper", stepKey: "Shipper", lookupKey: "Shipper", title: "Shipper", short: "Shipper", noun: "shipper", plural: "shippers", source: "shipperName" },
    { key: "consignee", stepKey: "Consignee", lookupKey: "Consignee", title: "Consignee", short: "Consignee", noun: "consignee", plural: "consignees", source: "consigneeName" },
    { key: "pol", stepKey: "PortOfLoading", lookupKey: "PortOfLoading", title: "Port of Loading", short: "Port of loading", noun: "port", plural: "ports", source: "portOfLoading", port: true },
    { key: "pod", stepKey: "PortOfDischarge", lookupKey: "PortOfDischarge", title: "Port of Discharge", short: "Port of discharge", noun: "port", plural: "ports", source: "portOfDischarge", port: true }
    // Agent and Vessel steps removed for now. To restore, add back:
    // { key: "agent", title: "Agent", short: "Agent", noun: "agent", plural: "agents", source: null },
    // { key: "vessel", title: "Vessel", short: "Vessel", noun: "vessel", plural: "vessels", source: "vesselName" }
];
var DocAiReview_ContainerStep = "ContainerTypes";   // the service's step after these, only on a bill with containers
var DocAiReview_LowConfidence = 0.8;   // values read with a confidence below this get the "Low confidence" badge
var DocAiReview_CompletedStatus = "Completed"; // bill status once Phase 3 (CompleteBill) has inserted the house B/L; shown as "Completed"

function DocAiReview_HouseAdded() {
    if (typeof Shipments_LoadAvailableShipments != "function") return;   // not opened from the Operations page
    jQuery("#hNumberOfHousesConnected").val((parseInt(jQuery("#hNumberOfHousesConnected").val()) || 0) + 1);
    Shipments_LoadAvailableShipments();
    GetListWithOpCodeAndHouseNoAndClientEmailAttr(jQuery("#hOperationID").val(), "/api/Operations/LoadWithParameters", null, "slDocsOutOperations"
        , { pPageNumber: 1, pPageSize: 99999, pWhereClause: " WHERE ID = " + jQuery("#hOperationID").val() + " OR MasterOperationID = " + jQuery("#hOperationID").val(), pOrderBy: "HouseNumber" }
        , function () { jQuery("#slEditInvoiceOperations").html(jQuery("#slDocsOutOperations").html()); });
    Routings_SetTableProperties();
}

function DocAiReview_Element(doc) {
    var root = DocAiExtract_Node("div", null, "docai-review");
    var data = doc.details || {}, bills = [];
    var state = { choices: {}, containerChoices: {}, foldedBill: null }, busy = false, screen = 0;
    var generation = DocAiExtract_Generation;
    var node = DocAiExtract_Node;

    function valid() { return generation == DocAiExtract_Generation; }
    function clear() { screen++; while (root.firstChild) root.removeChild(root.firstChild); }
    function disabled(on) {
        busy = on;
        Array.prototype.forEach.call(root.getElementsByTagName("button"), function (b) { if (on) { b.reviewWasDisabled = b.disabled; b.disabled = true; } else b.disabled = !!b.reviewWasDisabled; });
    }
    // Error message + field Validation messages, without repeats (the server may send the same text in both).
    function messages(e) {
        var seen = [];
        [e.Message || "Review is unavailable. Try again."].concat((e.ValidationErrors || []).map(function (v) { return v.Message; }))
            .forEach(function (m) { if (m && seen.indexOf(m) < 0) seen.push(m); });
        return seen;
    }
    function error(e, starting) {
        if (starting) { clear(); dialogFooter(true); }
        var alert = node("div", null, "alert alert-danger");
        messages(e).forEach(function (m) { alert.appendChild(node("div", m)); });
        root.insertBefore(alert, root.firstChild);
        if (!starting && ["BILL_REVIEW_VERSION_CHANGED", "MASTER_CONTEXT_CHANGED", "REFERENCES_ALREADY_CONFIRMED"].indexOf(e.Code) >= 0)
            loadList(messages(e).join(" "), true);
    }
    function request(action, body, done, starting, failure) {
        if (!valid() || busy) return;
        var view = screen;
        disabled(true);
        return jQuery.ajax({ url: strServerURL + "/api/DocumentReview/" + action,
            type: body == null ? "GET" : "POST", contentType: "application/json; charset=utf-8", dataType: "json", timeout: 30000,
            data: body == null ? undefined : JSON.stringify(body),
            success: function (response) {
                if (!valid() || view != screen) return;
                disabled(false);
                if (response && response.Error) { error(response.Error, starting); if (failure) failure(response.Error); }
                else if (response && response.Data != null) done(response.Data);
                else { error({}, starting); if (failure) failure({}); }
            },
            error: function (xhr) {
                if (!valid() || view != screen) return;
                disabled(false); var e = (xhr.responseJSON || {}).Error || {}; error(e, starting); if (failure) failure(e);
            }
        });
    }
    function name(option) { return option ? option.Name || option.LocalName || String(option.Id) : "\u2014"; }
    function loadList(notice, danger) {
        request("GetDocumentReview", { AIDocumentExtractionID: doc.localId }, function (summary) {
            state.choices = {}; state.containerChoices = {}; state.foldedBill = null;
            bills = (summary.BillReviews || []).map(function (b) {
                return { id: b.BillReviewId, billIndex: b.BillIndex, version: b.Version, status: b.ReviewStatus,
                    blNumber: b.BillOfLadingNumber, shipperName: b.ShipperName, consigneeName: b.ConsigneeName,
                    pol: b.PortOfLoading, pod: b.PortOfDischarge, containerCount: b.ContainerCount };
            });
            // Coming back to the workflow always starts on this list; each bill's action takes it to its next step.
            list(notice, danger);
        }, true);
    }
    function fields(rows, mapping) {
        var result = {};
        (rows || []).forEach(function (f) { result[mapping[f.name] || f.name] = { confidence: f.confidence, page: f.page }; });
        return result;
    }
    function mapBill(detail, summary) {
        var b = detail.Bill, aliases = { billOfLadingNumber: "blNumber", issueDate: "issueDate", totalGrossWeightKg: "grossWeight", grossWeight: "grossWeight" };
        var source = doc.resultType == "cargo-manifest.v1"
            ? (data.billsOfLading || []).concat(data.unidentifiedBillsOfLading || [])[summary.billIndex] || {}
            : { fields: data.header, containers: data.containers };
        summary.version = detail.Version; summary.status = detail.ReviewStatus;
        // A value that could not be read, or a saved choice that is no longer valid, is settled in the steps: the service
        // lets the bill go on, so these are notes. Any other issue blocks Proceed.
        var settled = ["REFERENCE_SEARCH_VALUE_MISSING", "SAVED_REFERENCE_NOT_AVAILABLE"];
        summary.issues = (detail.Issues || []).filter(function (x) { return settled.indexOf(x.Code) < 0; });
        summary.notes = (detail.Issues || []).filter(function (x) { return settled.indexOf(x.Code) >= 0; });
        summary.readable = !!b;
        if (!b) return summary;
        var map = { blNumber: "BillOfLadingNumber", issueDate: "DateOfIssue", shipperName: "ShipperName", shipperAddress: "ShipperAddress",
            consigneeName: "ConsigneeName", consigneeAddress: "ConsigneeAddress", notifyParty: "NotifyParty", vesselName: "VesselName",
            voyageNumber: "VoyageNumber", portOfLoading: "PortOfLoading", portOfDischarge: "PortOfDischarge", bookingNumber: "BookingNumber",
            hsCode: "HSCode", freightTerms: "FreightTerms", grossWeight: "TotalGrossWeightKg" };
        Object.keys(map).forEach(function (key) { summary[key] = b[map[key]]; });
        // The container types to match: one lookup per different type ({ LookupKey, SearchValue, Source.ItemIndexes }).
        var containerStep = (detail.ReferenceSteps || []).filter(function (x) { return x.StepKey == DocAiReview_ContainerStep; })[0];
        summary.containerLookups = containerStep ? containerStep.Lookups || [] : [];
        summary.fieldInfo = fields(source.fields, aliases);
        if (doc.resultType == "cargo-manifest.v1") {
            var header = fields(data.header, aliases);
            ["vesselName", "voyageNumber", "portOfLoading", "portOfDischarge"].forEach(function (key) { summary.fieldInfo[key] = header[key]; });
        }
        summary.containers = (b.Containers || []).map(function (c, i) {
            var info = fields(((source.containers || [])[i] || {}).fields, { grossWeight: "grossWeightKg" });
            return { containerNumber: c.ContainerNo, sealNumber: c.SealNo, containerType: c.Type, packages: c.Packages,
                grossWeightKg: c.GrossWeightKg, measurementCbm: c.MeasurementCbm, fieldInfo: info };
        });
        var packages = summary.containers.map(function (c) { return c.packages; });
        summary.packages = packages.length && packages.every(function (v) { return v != null; })
            ? packages.reduce(function (a, v) { return a + Number(v); }, 0) : null;
        return summary;
    }
    // The review screens (list included) have their own actions: the dialog's Close / Read footer stays hidden on them.
    function dialogFooter(on) { jQuery("#DocAiExtractModal .modal-footer").toggleClass("hide", !on); }
    // The upload row and its status line belong to the list; a bill's own screens hide them.
    function uploadArea(on) { jQuery("#txtDocAiFileName").closest(".row").add("#pDocAiStatus").toggleClass("hide", !on); }
    function top() { jQuery("#DocAiExtractModal").scrollTop(0); }
    function button(parent, text, icon, className, action) {
        var btn = node("button", null, className); btn.type = "button";
        if (icon) { btn.appendChild(node("i", null, "fa " + icon)); btn.appendChild(document.createTextNode(" ")); }
        btn.appendChild(document.createTextNode(text));
        btn.onclick = function () { if (valid() && !busy && !btn.disabled) action(); };
        parent.appendChild(btn); return btn;
    }
    function panel(parent, title, extra) {
        var section = node("section", null, "panel panel-default");
        var header = node("header", null, "panel-heading font-bold");
        header.appendChild(document.createTextNode(title));
        if (extra) header.appendChild(extra);
        section.appendChild(header);
        var body = node("div", null, "panel-body"); section.appendChild(body);
        parent.appendChild(section); return body;
    }
    // Low-confidence icon (orange text-warning, like the single-bill view); the hover text gives the exact
    // confidence and the source page. info: { confidence: 0..1, page: n } from the bill's / container's fieldInfo.
    function lowMark(info) {
        if (!info || info.confidence == null || !(Number(info.confidence) < DocAiReview_LowConfidence)) return null;
        var mark = node("span", null, "text-warning m-l-xs docai-review-low");
        mark.appendChild(node("i", null, "fa fa-exclamation-triangle"));
        mark.title = "Low confidence: " + Math.round(Number(info.confidence) * 1000) / 10 + "%" + (info.page != null ? ", page " + info.page : "");
        mark.setAttribute("aria-label", mark.title);   // icon only: the text is in the hover / screen-reader label
        return mark;
    }
    // original (Phase 3 only): the value read from the B/L when text is the resolved record. When the two differ the
    // field is marked Passed and its label and value are highlighted together; the read confidence no longer applies to it.
    function value(parent, label, text, className, info, original) {
        var changed = original !== undefined && plain(original).toUpperCase() != plain(text).toUpperCase();
        var box = node("div", null, className || "col-sm-6"), mark = changed ? null : lowMark(info);
        var field = changed ? node("div", null, "docai-review-changed") : box;
        var caption = node("div", label, "text-muted text-sm docai-review-label"); if (mark) caption.appendChild(mark);
        if (changed) caption.appendChild(node("span", "Passed", "badge docai-review-passed"));
        field.appendChild(caption);
        field.appendChild(node("p", plain(text) == "" ? "—" : text, "font-bold docai-review-value"));
        if (changed) box.appendChild(field);
        parent.appendChild(box); return box;
    }
    // The service sends a date as "2027-08-03T00:00:00": shown without the empty time.
    function dateText(text) { return plain(text).replace(/T00:00:00(\.0+)?Z?$/, ""); }
    function plain(text) { return text == null ? "" : String(text).trim(); }
    // "Back to all (n)": from any screen of a bill back to the file's list. Saved steps are kept (the bill is In Progress there).
    function footer(buttons) {
        var bar = node("div", null, "clearfix m-t-sm docai-review-footer");
        if (bills.length > 1) button(bar, "Back to all (" + bills.length + ")", null, "btn btn-default btn-sm pull-left", function () { list(); top(); });
        var right = node("div", null, "pull-right"); bar.appendChild(right);
        buttons(right);
        root.appendChild(bar);
    }

    // ---- choices -------------------------------------------------------------------------------------------
    function matching(bill, step) { return (bill.matching || {})[step.key] || { mode: "notFound" }; }
    function choice(index, step) {
        var key = index + "." + step.key;
        if (!state.choices[key]) {
            var m = matching(bills[index], step);
            state.choices[key] = m.mode == "found" ? { value: m.match, how: "found" }
                // closest matches: nothing is picked for the user; Continue stays disabled until they choose one
                : m.mode == "suggestions" && m.candidates && m.candidates.length ? { value: null, how: "suggested" }
                : { value: null, how: "search" };
        }
        return state.choices[key];
    }
    // An automatic match says how the service found it (ResolutionMethod): the record's own name or code, or a name
    // saved for the record on an earlier bill (alias).
    function matchText(method) {
        return method == "AutomaticAliasMatch" || method == 2 ? "Matched using saved alias"
            : method == "AutomaticExactMatch" || method == 1 ? "Exact match" : null;
    }
    function howText(how, method) {
        return how == "found" ? matchText(method) || "Matched automatically" : how == "suggested" ? "Closest match" : "Selected from all";
    }
    // Its colour on Review: a saved alias differs from an exact match.
    function howLabel(how, method) {
        return "label " + (how == "found" ? (method == "AutomaticAliasMatch" || method == 2 ? "label-primary" : "label-success") : how == "suggested" ? "label-info" : "label-warning");
    }

    // ---- phase 1: the bills ----------------------------------------------------------------------------------
    function list(notice, danger) {
        clear(); dialogFooter(false); uploadArea(true);
        if (!bills.length) {   // say why, and what to do next (the file card above has Change)
            var empty = node("div", null, "alert alert-info");
            empty.appendChild(node("div", "No bills of lading were found in this document.", "font-bold"));
            empty.appendChild(node("div", "Check that the file is a bill of lading or a cargo manifest, then use Change above to choose another file."));
            root.appendChild(empty);
        }
        if (notice) root.appendChild(node("div", notice, danger ? "alert alert-danger" : "alert alert-success"));
        var wrap = node("div", null, "docai-table-scroll"), table = node("table", null, "table table-hover text-sm");
        var head = node("thead"), tr = node("tr");
        ["HBL", "Shipper", "Consignee", "POL", "POD", "Status", "Action"].forEach(function (h) { var th = node("th", h); th.setAttribute("scope", "col"); tr.appendChild(th); });
        head.appendChild(tr); table.appendChild(head);
        var body = node("tbody"); table.appendChild(body);
        bills.forEach(function (b, i) {
            var row = node("tr");
            [b.blNumber, b.shipperName, b.consigneeName, b.pol, b.pod].forEach(function (v) { row.appendChild(node("td", v == null || v === "" ? "\u2014" : v)); });
            // Status (own column) and action, in the theme's Bootstrap label colours:
            // Ready for Review -> Review; In Progress -> Continue (to the step still needed); Confirmed (Phase 2 done)
            // and Completed (house B/L inserted) -> View Details.
            var look = b.status == DocAiReview_CompletedStatus ? { text: "Completed", label: "label-success", action: "View Details", actionIcon: "fa-eye" }
                : b.status == "ReferencesConfirmed" ? { text: "Confirmed", label: "label-info", action: "View Details", actionIcon: "fa-eye" }
                : inProgress(b) ? { text: "In Progress", label: "label-warning", action: "Continue", actionIcon: "fa-arrow-right" }
                : { text: "Ready for Review", label: "label-primary", action: "Review", actionIcon: "fa-play-circle-o" };
            var status = node("td");
            status.appendChild(node("span", look.text, "label " + look.label));
            row.appendChild(status);
            var action = node("td");
            button(action, look.action, look.actionIcon, "btn btn-link btn-sm", function () { open(i); });
            row.appendChild(action);
            row.ondblclick = function () { if (valid() && !busy) open(i); };
            body.appendChild(row);
        });
        wrap.appendChild(table); root.appendChild(wrap);
    }

    // ---- phase 2: the bill's details, read-only ----------------------------------------------------------------
    // The service returns every notify party in one text, with "Notify Party 2:", "Notify Party 3:"... inside it.
    // Split it for display only (the value itself is unchanged) and drop empty entries such as a trailing "Notify Party 3:".
    function notifyParties(text) {
        if (text == null) return [];
        return String(text).split(/\s*Notify\s+Party\s*\d+\s*:\s*/i)
            .map(function (p) { return p.replace(/^[\s,;\/]+|[\s,;\/]+$/g, ""); })
            .filter(function (p) { return p != ""; });
    }
    // Notify parties stacked in their own column of the Parties panel; more than two -> the rest behind a link.
    function notifyBlock(parent, entries, info) {
        var block = node("div");
        if (!entries.length) entries = [null];   // still show the field, with a dash
        var extra = node("div", null, "hide");
        entries.forEach(function (text, n) {
            value(n < 2 ? block : extra, entries.length > 1 ? "Notify party " + (n + 1) : "Notify party", text, "docai-review-field", n == 0 ? info : null);
        });
        block.appendChild(extra);
        if (entries.length > 2) {
            var more = entries.length - 2;
            var label = "Show " + more + " more notify part" + (more == 1 ? "y" : "ies");
            var toggle = button(block, label, "fa-chevron-down", "btn btn-link btn-sm p-l-none", function () {
                var open = extra.className.indexOf("hide") >= 0;
                extra.className = open ? "" : "hide";
                toggle.lastChild.textContent = open ? "Show fewer notify parties" : label;
                toggle.firstChild.className = "fa " + (open ? "fa-chevron-up" : "fa-chevron-down");
                toggle.setAttribute("aria-expanded", String(open));
            });
            toggle.setAttribute("aria-expanded", "false");
        }
        parent.appendChild(block);
    }

    // Label/value fields two per line, each pair in its own row: a tall value (a name that wraps) can't
    // let the next field float up beside it, so every field stays in its column whatever the text length.
    // items: [[label, text, info], ...]
    function pairs(parent, items) {
        for (var i = 0; i < items.length; i += 2) {
            var row = node("div", null, "row docai-review-row");
            items.slice(i, i + 2).forEach(function (f) { value(row, f[0], f[1], null, f[2], f[3]); });
            parent.appendChild(row);
        }
    }

    // Makes the "Bill of Lading Details" bar open and close the cards below it (open by default): adds
    // "Show details" / "Hide details" with a chevron after the BL number and date. The choice is kept
    // from step to step for the same bill (state.foldedBill). Returns the element that holds the cards.
    // Styles: .docai-review-fold in _ExtractWithAiModal.cshtml.
    function foldable(parent, strip, title, index) {
        var content = node("div"), toggle = node("button", null, "docai-review-fold-toggle"), hint = node("span", null, "docai-review-fold-hint");
        content.id = "divDocAiReview-billDetails";
        toggle.type = "button"; toggle.setAttribute("aria-controls", content.id);
        hint.setAttribute("aria-hidden", "true");   // the button's aria-expanded says it to screen readers
        while (title.firstChild) toggle.appendChild(title.firstChild);
        title.appendChild(toggle); title.parentNode.appendChild(hint);
        function show() {
            var open = state.foldedBill !== index;
            content.className = open ? "" : "hide";
            hint.textContent = open ? "Hide details" : "Show details";
            hint.appendChild(node("i", null, "fa " + (open ? "fa-angle-up" : "fa-angle-down")));
            toggle.setAttribute("aria-expanded", String(open));
        }
        strip.className += " docai-review-fold";
        strip.onclick = function (e) {   // the whole strip, the button included
            if (!toggle.contains(e.target) && String(window.getSelection())) return;   // selecting the BL number to copy it
            state.foldedBill = state.foldedBill === index ? null : index; show();
        };
        show(); parent.appendChild(content);
        return content;
    }

    // resolved (Phase 3): the matched records' names by field (shipperName, consigneeName, portOfLoading,
    // portOfDischarge). Those fields show the resolved name, with the B/L value as the original to compare.
    // foldIndex (matching steps only): the bill's index, to make the section collapsible.
    function billDetails(parent, b, resolved, foldIndex) {
        var info = b.fieldInfo || {};   // per field: { confidence, page }
        resolved = resolved || {};
        function shown(key) { return resolved[key] != null ? resolved[key] : b[key]; }
        function original(key) { return resolved[key] != null ? b[key] : undefined; }
        var strip = node("section", null, "panel panel-default docai-review-bar"), body = node("div", null, "panel-body clearfix");
        var title = node("h4");
        title.appendChild(node("i", null, "fa fa-file-text-o")); title.appendChild(document.createTextNode(" Bill of Lading Details"));
        body.appendChild(title);
        var ids = node("div", null, "docai-review-ids");
        value(ids, "BL number", b.blNumber, "docai-review-id", info.blNumber); value(ids, "Date of issue", dateText(b.issueDate), "docai-review-id", info.issueDate);
        body.appendChild(ids); strip.appendChild(body); parent.appendChild(strip);
        if (foldIndex != null) parent = foldable(parent, strip, title, foldIndex);

        // Parties across the full width: Shipper | Consignee | Notify parties. A grid (.docai-review-parties) puts the
        // names on one line and the addresses on the next, so Shipper and Consignee are always the same height (and so
        // are their addresses) however the text wraps; the notify parties take the third column. Below 768px the
        // fields stack in this order: shipper, its address, consignee, its address, notify parties.
        var parties = node("div", null, "docai-review-parties");
        value(parties, "Shipper", shown("shipperName"), "docai-review-field", info.shipperName, original("shipperName"));
        value(parties, "Shipper address", b.shipperAddress, "docai-review-field", info.shipperAddress);
        value(parties, "Consignee", shown("consigneeName"), "docai-review-field", info.consigneeName, original("consigneeName"));
        value(parties, "Consignee address", b.consigneeAddress, "docai-review-field", info.consigneeAddress);
        notifyBlock(parties, notifyParties(b.notifyParty), info.notifyParty);
        panel(parent, "Parties").appendChild(parties);

        // Then Voyage & Routing on the left, Cargo Details and Freight & Terms stacked on the right;
        // the left card stretches to the height of the two right cards together (.docai-review-cols).
        var row2 = node("div", null, "row docai-review-cols"), left2 = node("div", null, "col-sm-6"), right2 = node("div", null, "col-sm-6");
        pairs(panel(left2, "Voyage & Routing"), [["Vessel name", b.vesselName, info.vesselName], ["Voyage no.", b.voyageNumber, info.voyageNumber],
            ["Port of loading", shown("portOfLoading"), info.portOfLoading, original("portOfLoading")],
            ["Port of discharge", shown("portOfDischarge"), info.portOfDischarge, original("portOfDischarge")],
            ["Booking number", b.bookingNumber, info.bookingNumber]]);
        var cargo = node("div", null, "row docai-review-row");
        value(cargo, "HS code", b.hsCode, "col-sm-4", info.hsCode); value(cargo, "Packages", b.packages, "col-sm-4", info.packages); value(cargo, "Gross weight", b.grossWeight, "col-sm-4", info.grossWeight);
        panel(right2, "Cargo Details").appendChild(cargo);
        var terms = node("div", null, "row docai-review-row");
        value(terms, "Freight terms", b.freightTerms, null, info.freightTerms);
        panel(right2, "Freight & Terms").appendChild(terms);
        row2.appendChild(left2); row2.appendChild(right2); parent.appendChild(row2);

        var containers = b.containers || [];
        var count = node("span", containers.length + " Containers", "badge bg-info m-l-sm");
        var cBody = panel(parent, "Containers", count);
        var wrap = node("div", null, "docai-table-scroll"), table = node("table", null, "table table-hover text-sm m-b-none");
        var head = node("thead"), tr = node("tr");
        ["#", "Container number", "Seal number", "Type", "Packages", "Gross weight (kgs)", "Measurement"].forEach(function (h) { var th = node("th", h); th.setAttribute("scope", "col"); tr.appendChild(th); });
        head.appendChild(tr); table.appendChild(head);
        var body2 = node("tbody"); table.appendChild(body2);
        var typesChanged = false;
        containers.forEach(function (c, i) {
            var r = node("tr"); r.appendChild(node("td", i + 1));
            ["containerNumber", "sealNumber", "containerType", "packages", "grossWeightKg", "measurementCbm"].forEach(function (key) {
                // Phase 3: the container type chosen in Step 5. When one differs from the B/L text, Passed shows once, beside the count.
                var text = c[key], chosen = key == "containerType" && resolved.containerTypes ? resolved.containerTypes[i] : null;
                var changed = chosen != null && plainType(chosen) != plainType(c[key]);
                if (chosen != null) text = chosen;
                var mark = changed ? null : lowMark((c.fieldInfo || {})[key]);
                var td = node("td", text == null ? "\u2014" : text, key == "containerNumber" ? "font-bold" : null);
                if (changed) typesChanged = true;
                if (mark) td.appendChild(mark);
                r.appendChild(td);
            });
            body2.appendChild(r);
        });
        if (typesChanged) count.parentNode.appendChild(node("span", "Passed", "badge docai-review-passed"));
        wrap.appendChild(table); cBody.appendChild(wrap);
    }

    function details(index) {
        request("GetBillReview/" + encodeURIComponent(bills[index].id), null, function (detail) {
            var bill = mapBill(detail, bills[index]);
            bill.resume = { refs: detail.ResolvedReferences || [], next: detail.NextStepKey || null };   // steps already saved
            clear(); top(); dialogFooter(false); uploadArea(false);
            if (bill.issues.length) {
                var issues = node("div", null, "alert alert-danger");
                bill.issues.forEach(function (issue) { issues.appendChild(node("div", issue.Message)); }); root.appendChild(issues);
            }
            if (bill.notes.length && !bill.issues.length) {   // the same note can come once per container type: shown once
                var notes = node("div", null, "alert alert-warning");
                messages({ ValidationErrors: bill.notes, Message: bill.notes[0].Message }).forEach(function (m) { notes.appendChild(node("div", m)); });
                root.appendChild(notes);
            }
            if (bill.readable) billDetails(root, bill);
            else if (!bill.issues.length) root.appendChild(node("div", "This bill could not be read.", "alert alert-danger"));
            footer(function (right) {
                if (bills.length < 2) button(right, "Back", null, "btn btn-default btn-sm", function () { list(); });
                var proceed = button(right, "Proceed", null, "btn btn-primary btn-sm m-l-xs", function () { resolve(index); });
                proceed.disabled = !bill.readable || bill.issues.length > 0 || finished(bill);
            });
        });
    }
    // Phase 2 is done: references confirmed (Confirmed), or the house B/L inserted too (Completed).
    function finished(b) { return b.status == "ReferencesConfirmed" || b.status == DocAiReview_CompletedStatus; }
    // Started but not confirmed (In Progress): a step is saved. The service starts every bill at Version 1 and only a
    // saved step (or Confirm / Complete) raises it.
    function inProgress(b) { return b.status == "InReview" && b.version > 1; }
    // A bill that finished Phase 2 reopens on Phase 3 (Create): a Confirmed one can still be completed there.
    // An In Progress bill goes straight to the step it still needs; any other bill starts on its details.
    function open(index) {
        if (finished(bills[index])) reopenReview(index); else if (inProgress(bills[index])) continueReview(index); else details(index);
    }
    // Continue: load the bill's saved steps, then resume at the next unsaved one (resolve -> NextStepKey), or on Review
    // when every step is saved. A bill that can't go on (unreadable, issues, or finished meanwhile) shows its details.
    function continueReview(index) {
        request("GetBillReview/" + encodeURIComponent(bills[index].id), null, function (detail) {
            var bill = mapBill(detail, bills[index]);
            bill.resume = { refs: detail.ResolvedReferences || [], next: detail.NextStepKey || null };
            if (!bill.readable || bill.issues.length > 0 || finished(bill)) { details(index); return; }
            resolve(index);
        });
    }
    // Every reference saved for the bill comes back in ResolvedReferences (matched to its step by LookupKey).
    function reopenReview(index) {
        request("GetBillReview/" + encodeURIComponent(bills[index].id), null, function (detail) {
            var bill = mapBill(detail, bills[index]);
            if (!finished(bill)) { details(index); return; }   // changed since the list was loaded
            bill.matching = {};
            DocAiReview_Steps.forEach(function (s) {
                var saved = savedReference(detail.ResolvedReferences, s);
                bill.matching[s.key] = saved ? { mode: "found", match: saved.option, method: saved.method, searchValue: saved.searchValue, sourceParty: saved.sourceParty }
                    : { mode: "notFound" };
                state.choices[index + "." + s.key] = { value: saved ? saved.option : null, how: saved ? saved.how : "search" };
            });
            restoreContainers(index, detail.ResolvedReferences);
            create(index);
        });
    }
    // A step's saved reference (ResolvedReferences, by LookupKey) and how it was chosen, in the steps' terms.
    function savedReference(refs, s) {
        var r = (refs || []).filter(function (x) { return x.LookupKey == s.lookupKey; })[0];
        if (!r) return null;
        var method = r.ResolutionMethod;
        var how = method == "AutomaticExactMatch" || method == "AutomaticAliasMatch" || method == 1 || method == 2 ? "found"
            : method == "SuggestedSelection" || method == 3 ? "suggested" : "search";
        return { option: { Id: r.Id, Name: r.Name }, method: method, how: how, searchValue: r.SearchValue, sourceParty: r.SourceParty };
    }
    // Proceed: start from the first step, or - when steps were already saved (an earlier, unfinished review) - keep
    // those choices and continue at the next unsaved step (NextStepKey), or on Review when every step is saved.
    function resolve(index) {
        var bill = bills[index], resume = bill.resume || { refs: [] };
        bill.matching = {}; bill.saved = {};
        DocAiReview_Steps.forEach(function (s) {
            delete state.choices[index + "." + s.key];
            var saved = savedReference(resume.refs, s);
            if (!saved) return;
            state.choices[index + "." + s.key] = { value: saved.option, how: saved.how };
            bill.saved[s.key] = { Id: saved.option.Id, method: saved.method, searchValue: saved.searchValue, sourceParty: saved.sourceParty };
        });
        bill.containerMatching = null; restoreContainers(index, resume.refs);
        if (!resume.refs.length) { step(index, 0); return; }
        var next = DocAiReview_Steps.filter(function (s) { return s.stepKey == resume.next; })[0];
        if (next) step(index, DocAiReview_Steps.indexOf(next));
        else if (DocAiReview_Steps.every(function (s) { return bill.saved[s.key]; })) { if (resume.next) containers(index); else review(index); }
        else step(index, 0);
    }
    // One step's match from the review service: found (Match), suggestions (Candidates) or not found.
    function resolveStep(index, s, done) {
        var bill = bills[index];
        request("ResolveReferences", { BillReviewId: bill.id, ExpectedVersion: bill.version, StepKey: s.stepKey }, function (r) {
            bill.version = r.Version;
            applyResolution(bill, s, r);
            done();
        });
    }
    // resolution: the step's answer, { StepKey, Lookups: [one result per lookup] }.
    function applyResolution(bill, s, resolution) {
        var r = (resolution.Lookups || []).filter(function (x) { return x.LookupKey == s.lookupKey; })[0] || {};
        var candidates = r.Candidates || [];
        if (s.port) [r.Match].concat(candidates).forEach(portName);
        bill.matching = bill.matching || {};
        bill.matching[s.key] = { mode: r.Match ? "found" : candidates.length ? "suggestions" : "notFound",
            match: r.Match, candidates: candidates, method: r.ResolutionMethod, searchValue: r.SearchValue, sourceParty: r.SourceParty };
    }
    // Continue / Review: save this step's choice (SubmitReferenceStep), then go on. Saving a step again replaces its
    // earlier choice; an unchanged choice is not sent again. The method must agree with the service's current match:
    // its own method for "found", SuggestedSelection for a closest match, ManualSelection for a search pick.
    function saveStep(index, n, done) {
        if (finished(bills[index])) { done(); return; }   // confirmed: the steps are only looked at, nothing is saved
        var s = DocAiReview_Steps[n], bill = bills[index], c = choice(index, s), m = matching(bill, s);
        var method = c.how == "found" ? m.method : c.how == "suggested" ? "SuggestedSelection" : "ManualSelection";
        bill.saved = bill.saved || {};
        var last = bill.saved[s.key];
        if (last && last.Id == c.value.Id && last.method == method) { done(); return; }
        request("SubmitReferenceStep", { BillReviewId: bill.id, ExpectedVersion: bill.version, StepKey: s.stepKey,
            Selections: [{ LookupKey: s.lookupKey, Id: c.value.Id, ResolutionMethod: method }] }, function (r) {
            var p = r.Progress || {};
            if (p.Version) bill.version = p.Version;
            if (p.ReviewStatus) bill.status = p.ReviewStatus;
            bill.saved[s.key] = { Id: c.value.Id, method: method, searchValue: m.searchValue };
            // The service resolves the next unsaved reference too; use it when it is the step we are going to.
            var next = DocAiReview_Steps[n + 1], nr = r.NextResolution;
            if (next && nr && nr.StepKey == next.stepKey && !(bill.matching || {})[next.key]) applyResolution(bill, next, nr);
            else if (!next && nr && nr.StepKey == DocAiReview_ContainerStep && !bill.containerMatching) applyContainers(bill, nr);
            done();
        }, false, function (e) {
            // The match changed since the step was shown, or the chosen customer / port is no longer available:
            // match this step again and keep the server's message on it.
            if (!staleReference(e)) return;
            forget(index, s); carried = e; step(index, n);
        });
    }
    // ---- recovering from a stale choice --------------------------------------------------------------------------
    var carried = null;   // a server message to show again on the screen drawn after it
    function showCarried() { if (carried) { var e = carried; carried = null; error(e); } }
    function forget(index, s) {
        var bill = bills[index];
        delete (bill.matching || {})[s.key]; delete (bill.saved || {})[s.key]; delete state.choices[index + "." + s.key];
    }
    function staleReference(e) {
        return !!e && (e.Code == "REFERENCE_RESOLUTION_CHANGED" || (e.ValidationErrors || []).some(function (v) {
            return v.Code == "CUSTOMER_NOT_AVAILABLE" || v.Code == "PORT_NOT_AVAILABLE" || v.Code == "CONTAINER_TYPE_NOT_AVAILABLE";
        }));
    }
    function aliasConflict(e) { return !!e && ["CUSTOMER_ALIAS_CONFLICT", "PORT_ALIAS_CONFLICT", "CONTAINER_TYPE_ALIAS_CONFLICT"].indexOf(e.Code) >= 0; }
    // Confirm refused: the lookups named in the issues ("ResolvedReferences.<LookupKey>"), then their steps in step order.
    function affectedKeys(e) {
        return ((e && e.ValidationErrors) || []).filter(function (v) {
            return ["REFERENCE_REQUIRED", "SAVED_REFERENCE_NOT_AVAILABLE", "CUSTOMER_NOT_AVAILABLE", "PORT_NOT_AVAILABLE",
                "CONTAINER_TYPE_NOT_AVAILABLE", "CONTAINER_TYPE_SELECTIONS_INVALID"].indexOf(v.Code) >= 0;
        }).map(function (v) { return String(v.FieldPath || "").replace(/^ResolvedReferences\./, ""); });
    }
    function affectedSteps(e) {
        var keys = affectedKeys(e);
        return DocAiReview_Steps.filter(function (s) { return keys.indexOf(s.lookupKey) >= 0; });
    }
    function affectedContainers(index, e) {
        var keys = affectedKeys(e);
        return containerGroups(bills[index]).map(function (g) { return g.key; }).filter(function (key) { return keys.indexOf(key) >= 0; });
    }
    // Match the container types again: the given ones lose their choice, the others keep theirs. All are saved again.
    function forgetContainers(index, keys) {
        keys.forEach(function (key) { delete (state.containerChoices[index] || {})[key]; });
        bills[index].containerMatching = null; bills[index].savedContainers = null;
    }
    // Ports are shown as "Name (CODE)", like the ports list.
    function portName(p) { if (p && p.Code && p.Name) p.Name = p.Name + " (" + p.Code + ")"; }

    // ---- matching steps --------------------------------------------------------------------------------------
    // Stepper in the panel heading, beside the title: numbered circles joined by a line, each label under its circle.
    // Done steps are filled with a check, the current one is ringed. Styles: .docai-review-stepper in _ExtractWithAiModal.cshtml.
    function stepper(current, b) {
        var list = node("ol", null, "list-unstyled docai-review-stepper");
        DocAiReview_Steps.map(function (s) { return s.title; }).concat(hasContainers(b) ? ["Container Type", "Review"] : ["Review"]).forEach(function (t, i) {
            var item = node("li", null, i < current ? "is-done" : i == current ? "is-current" : null);
            var circle = node("span", i < current ? null : i + 1, "docai-review-stepper-circle"); circle.setAttribute("aria-hidden", "true");
            if (i < current) circle.appendChild(node("i", null, "fa fa-check"));
            if (i == current) item.setAttribute("aria-current", "step");
            item.appendChild(circle);
            item.appendChild(node("span", t, "docai-review-stepper-label"));
            list.appendChild(item);
        });
        return list;
    }

    function searchAll(parent, index, s, picked, onChange) {
        var box = node("div", null, "form-group m-t-sm m-b-none docai-review-search");
        var id = "slDocAiReview-" + s.key;
        var label = node("label", "Search all " + s.plural); label.setAttribute("for", id); box.appendChild(label);
        var select = node("select", null, "form-control input-sm"); select.id = id;
        var empty = node("option", "Select a " + s.noun); empty.value = ""; select.appendChild(empty);
        box.appendChild(select); parent.appendChild(box);
        // Customers: SearchCustomers -> { Customers, HasMore }; ports: SearchPorts -> { Ports, HasMore } (shown "Name (CODE)").
        var action = s.port ? "SearchPorts" : "SearchCustomers";
        function rows(r) { var list = (s.port ? r.Ports : r.Customers) || []; if (s.port) list.forEach(portName); return list; }
        var query = 0, searchTimer, searchView = screen, searching = false;
        function searchingNow(on) { if (searching != on) { searching = on; disabled(on); } }
        function search(text, page, done, failed) {
            if (!valid() || searchView != screen || text.length < 2) return;
            searchingNow(true);
            var ticket = ++query, view = screen;
            return jQuery.ajax({ url: strServerURL + "/api/DocumentReview/" + action, type: "POST",
                contentType: "application/json; charset=utf-8", dataType: "json", timeout: 30000,
                data: JSON.stringify(s.port ? { BillReviewId: bills[index].id, SearchText: text, Page: page, PageSize: 20 }
                    : { BillReviewId: bills[index].id, LookupKey: s.lookupKey, SearchText: text, Page: page, PageSize: 20 }),   // customers: which party
                success: function (r) {
                    if (!valid() || view != screen || ticket != query) return;
                    searchingNow(false);
                    if (r.Error) { error(r.Error); if (failed) failed(); } else done(r.Data || {});
                }, error: function (xhr, textStatus) {
                    if (!valid() || view != screen || ticket != query) return;
                    searchingNow(false);
                    // select2 aborts the running search when the text changes: not an error.
                    if (textStatus != "abort") error((xhr.responseJSON || {}).Error || {});
                    if (failed) failed();
                } });
        }
        var jq = (window.$ && $.fn && $.fn.select2) ? $ : (jQuery.fn.select2 ? jQuery : null);
        (jq || jQuery)(select).on("change", function () {
            if (!valid() || busy) return;
            var option = select.options[select.selectedIndex];
            onChange(select.value ? { Id: Number(select.value), Name: option.textContent } : null);
        });
        if (picked) { var o = node("option", name(picked)); o.value = picked.Id; o.selected = true; select.appendChild(o); }
        if (jq) {
            jq(select).css({ width: "100%" }).select2({ dropdownParent: jq("#DocAiExtractModal"), minimumInputLength: 2, placeholder: "Select a " + s.noun,
                ajax: { delay: 300, transport: function (params, success, failure) {
                    return search(params.data.term || "", params.data.page || 1, function (r) {
                        success({ results: rows(r).map(function (c) { return { id: c.Id, text: name(c) }; }), pagination: { more: !!r.HasMore } });
                    }, failure);
                }, processResults: function (r) { return r; } } });
        } else {
            var input = node("input", null, "form-control input-sm"); input.type = "text"; input.placeholder = "Type at least 2 characters";
            box.insertBefore(input, select);
            var nextPage = 1, searchText = "";
            var more = button(box, "More " + s.plural, null, "btn btn-link btn-sm hide", function () { fetchPage(); });
            function fetchPage() {
                search(searchText, nextPage, function (r) {
                    rows(r).forEach(function (c) { var o = node("option", name(c)); o.value = c.Id; select.appendChild(o); });
                    nextPage++; more.className = "btn btn-link btn-sm" + (r.HasMore ? "" : " hide");
                });
            }
            input.oninput = function () {
                if (!valid() || searchView != screen) return;
                query++; searchingNow(false); clearTimeout(searchTimer); onChange(null);
                while (select.children.length > 1) select.removeChild(select.lastChild);
                more.className = "btn btn-link btn-sm hide";
                if (input.value.trim().length < 2) return;
                searchText = input.value.trim(); nextPage = 1; more.className = "btn btn-link btn-sm hide";
                searchTimer = setTimeout(fetchPage, 300);
            };
        }
    }

    function step(index, n) {
        var s = DocAiReview_Steps[n], bill = bills[index];
        if (!(bill.matching || {})[s.key]) { resolveStep(index, s, function () { step(index, n); }); return; }   // match on the server first, then show
        clear(); top(); dialogFooter(false); uploadArea(false);
        var m = matching(bill, s), current = choice(index, s), continueButton = null;
        // A confirmed bill's steps are read-only: each shows its saved choice the way a found match is shown.
        if (finished(bill) && current.value) m = jQuery.extend({}, m, { mode: "found", match: current.value });
        else if (m.mode == "found") { current.value = m.match; current.how = "found"; }   // a found step has no other choice
        var extracted = m.searchValue || (s.source ? bill[s.source] : null);
        function refresh() { if (continueButton) continueButton.disabled = !current.value && !finished(bill); }   // confirmed: always move on

        var body = panel(root, (m.mode == "found" ? s.short : "Match " + s.title) + " · Step " + (n + 1) + " of " + stepCount(bill), stepper(n, bill));
        body.parentNode.firstChild.className += " docai-review-stepper-heading";
        // The value read from the B/L stands on its own, above the match result: larger and bold, selected whole with
        // one click (user-select: all) to copy. Styles: .docai-review-source in _ExtractWithAiModal.cshtml.
        var source = node("div", null, "docai-review-source clearfix");
        // One line where it fits: the label, then the value beside it (a long value wraps under it).
        source.appendChild(node("span", "Read from B/L \u00b7 " + (s.port ? s.title : m.sourceParty || s.title) + ":", "text-muted text-sm m-r-xs"));
        var sourceValue = node("span", extracted || "\u2014", "docai-review-source-value");
        source.appendChild(sourceValue);
        body.appendChild(source);
        if (m.mode == "found") {
            // The matched record is the main line; a short title says what it is (styles: .docai-review-found).
            var found = node("div", null, "alert alert-info m-b-none docai-review-found");
            // Compact: the check icon on the left, the title and the matched record beside it.
            var icon = node("i", null, "fa fa-check-circle pull-left docai-review-found-icon"), text = node("div", null, "docai-review-found-text");
            icon.setAttribute("aria-hidden", "true"); found.appendChild(icon);
            var foundTitle = node("div", s.short + " found", "docai-review-found-title"), foundHow = matchText(m.method);
            // How it was matched, as a badge beside the title (none for a confirmed bill's own choice).
            if (foundHow) foundTitle.appendChild(node("span", foundHow, "docai-review-found-how"));
            text.appendChild(foundTitle);
            text.appendChild(node("div", name(m.match), "docai-review-found-name"));
            found.appendChild(text);
            body.appendChild(found);
        } else {
            var suggestions = m.mode == "suggestions" && m.candidates && m.candidates.length;
            // Heading, one short line, then the options (Bootstrap .radio rows).
            body.appendChild(node("h4", suggestions ? "No exact match found" : "No " + s.noun + " match found", "font-bold m-t-none m-b-xs"));
            body.appendChild(node("p", suggestions ? "Choose the closest match or search all " + s.plural + "."
                : "No " + s.noun + " is close to this name. Search all " + s.plural + " and select one to continue.", "text-muted"));
            var searchHost = node("div");
            function showSearch(on) {
                while (searchHost.firstChild) searchHost.removeChild(searchHost.firstChild);
                if (on) searchAll(searchHost, index, s, current.how == "search" ? current.value : null, function (v) {
                    current.value = v; current.how = "search"; refresh();
                });
            }
            if (suggestions) {
                body.appendChild(node("div", "Suggested matches", "font-bold m-t m-b-xs"));
                var group = node("div", null, "docai-review-options m-l");
                m.candidates.concat([null]).forEach(function (name, i) {
                    var row = node("div", null, "radio"), label = node("label"), radio = node("input");
                    radio.type = "radio"; radio.name = "rbDocAiReview-" + s.key; radio.value = name == null ? "" : name.Id;
                    radio.checked = name == null ? current.how == "search" : current.how == "suggested" && !!current.value && current.value.Id == name.Id;   // a saved choice is a different object
                    radio.onchange = function () {
                        if (!valid() || busy) return;
                        if (name == null) { current.value = null; current.how = "search"; showSearch(true); }
                        else { current.value = name; current.how = "suggested"; showSearch(false); }
                        refresh();
                    };
                    label.appendChild(radio); label.appendChild(document.createTextNode(" " + (name == null ? "None of these – search all " + s.plural : (name.Name || name.LocalName || name.Id))));
                    row.appendChild(label); group.appendChild(row);
                });
                body.appendChild(group);
                body.appendChild(searchHost);
                showSearch(current.how == "search");
            } else {
                body.appendChild(searchHost);
                showSearch(true);
            }
        }

        billDetails(root, bills[index], null, index);
        footer(function (right) {
            button(right, "Back", null, "btn btn-default btn-sm", function () { if (n == 0) details(index); else step(index, n - 1); });
            continueButton = button(right, "Continue", null, "btn btn-primary btn-sm m-l-xs", function () {
                saveStep(index, n, function () { if (n < DocAiReview_Steps.length - 1) step(index, n + 1); else if (hasContainers(bill)) containers(index); else review(index); });
            });
        });
        refresh();
        showCarried();
    }

    // ---- container types (Step 5) ----------------------------------------------------------------------------------
    // One step of the review service (ContainerTypes) with one lookup per different type read from the B/L, shown as
    // one table row each and resolved like the other steps: found / closest matches / search all. All the types are
    // saved together. A bill with no containers has no such step.
    function hasContainers(b) { return !!(b && b.containerLookups && b.containerLookups.length); }
    function stepCount(b) { return DocAiReview_Steps.length + (hasContainers(b) ? 1 : 0); }
    // "40' HC", "40HC" and "40 hc" compare equal: letters and digits only, upper case.
    function plainType(t) { return String(t == null ? "" : t).toUpperCase().replace(/[^A-Z0-9]/g, ""); }
    function containersText(count) { return count + (count == 1 ? " container" : " containers"); }
    // The service's lookups as rows: the B/L text and the containers it was read from (ItemIndexes: positions in the bill).
    function containerGroups(b) {
        return ((b && b.containerLookups) || []).map(function (l) {
            var indexes = (l.Source || {}).ItemIndexes || [];
            return { key: l.LookupKey, text: plain(l.SearchValue), indexes: indexes, count: indexes.length,
                numbers: indexes.map(function (i) { return plain(((b.containers || [])[i] || {}).containerNumber); }).filter(function (x) { return x; }) };
        });
    }
    // The step's answer: per LookupKey the match, or up to 3 closest matches (Candidates).
    function applyContainers(bill, resolution) {
        bill.containerMatching = {};
        (resolution.Lookups || []).forEach(function (l) {
            bill.containerMatching[l.LookupKey] = { match: l.Match, candidates: l.Candidates || [], method: l.ResolutionMethod };
        });
    }
    function containerMatch(b, g) { return (b.containerMatching || {})[g.key] || { match: null, candidates: [] }; }
    function containerChoice(index, g) {
        var all = state.containerChoices[index] = state.containerChoices[index] || {}, b = bills[index], m = containerMatch(b, g), c = all[g.key];
        if (!c && !b.containerMatching) return { value: null, how: "search" };   // not matched yet: nothing is kept
        if (m.match) c = { value: m.match, how: "found", found: true };   // a found type has no other choice
        else if (!c) c = { value: null, how: m.candidates.length ? "suggested" : "search" };
        else if (b.containerMatching && c.how != "search") {   // a saved choice, matched again: is it still one of the closest?
            c.found = false;
            if (c.value || !m.candidates.length)
                c.how = m.candidates.some(function (t) { return c.value && t.Id == c.value.Id; }) ? "suggested" : "search";
        }
        return all[g.key] = c;
    }
    // The types saved for the bill (ResolvedReferences, by LookupKey).
    function restoreContainers(index, refs) {
        var all = state.containerChoices[index] = {};
        containerGroups(bills[index]).forEach(function (g) {
            var saved = savedReference(refs, { lookupKey: g.key });
            if (saved) all[g.key] = { value: saved.option, how: saved.how, found: saved.how == "found", method: saved.method };
        });
        bills[index].savedContainers = JSON.stringify(containerSelections(index));
    }
    // The step is saved whole: one selection per type, with the method that agrees with the service's match (as saveStep).
    function containerSelections(index) {
        return containerGroups(bills[index]).map(function (g) {
            var c = containerChoice(index, g);
            return { LookupKey: g.key, Id: c.value ? c.value.Id : null,
                ResolutionMethod: c.how == "found" ? containerMatch(bills[index], g).method || c.method : c.how == "suggested" ? "SuggestedSelection" : "ManualSelection" };
        });
    }
    function saveContainers(index, done) {
        var bill = bills[index], selections = containerSelections(index), text = JSON.stringify(selections);
        if (finished(bill) || text == bill.savedContainers) { done(); return; }   // read-only, or unchanged
        request("SubmitReferenceStep", { BillReviewId: bill.id, ExpectedVersion: bill.version, StepKey: DocAiReview_ContainerStep,
            Selections: selections }, function (r) {
            var p = r.Progress || {};
            if (p.Version) bill.version = p.Version;
            if (p.ReviewStatus) bill.status = p.ReviewStatus;
            bill.savedContainers = text;
            done();
        }, false, function (e) {
            // As in saveStep: match again and keep the server's message. A type that is no longer available (named by
            // its place in Selections) loses its choice.
            if (!staleReference(e)) return;
            forgetContainers(index, (e.ValidationErrors || []).map(function (v) {
                var at = /^Selections\[(\d+)\]/.exec(v.FieldPath || "");
                return at && selections[at[1]] ? selections[at[1]].LookupKey : null;
            }).filter(function (key) { return key; }));
            carried = e; containers(index);
        });
    }
    // "Search all types" (select2): the service's container types, page by page. A late answer for a screen that was left is ignored.
    function searchContainerTypes(index, params, success, failure) {
        var view = screen;
        return jQuery.ajax({ url: strServerURL + "/api/DocumentReview/SearchContainerTypes", type: "POST",
            contentType: "application/json; charset=utf-8", dataType: "json", timeout: 30000,
            data: JSON.stringify({ BillReviewId: bills[index].id, SearchText: params.term || "", Page: params.page || 1, PageSize: 20 }),
            success: function (r) {
                if (!valid() || view != screen) return;
                if (r.Error) { error(r.Error); failure(); return; }
                var d = r.Data || {};
                success({ results: (d.ContainerTypes || []).map(function (t) { return { id: t.Id, text: name(t) }; }), pagination: { more: !!d.HasMore } });
            }, error: function (xhr, textStatus) {
                if (!valid() || view != screen) return;
                // select2 aborts the running search when the text changes: not an error.
                if (textStatus != "abort") error((xhr.responseJSON || {}).Error || {});
                failure();
            } });
    }
    // One table row per type: the B/L text, its containers, then the exact match, or the choice (styles:
    // .docai-review-type-* in _ExtractWithAiModal.cshtml): the closest matches as one group, a divider, then
    // "Search all types" with its list (shown once chosen). How each type was chosen shows on Review.
    function containerRow(tbody, index, g, k, current, readOnly, refresh) {
        var r = node("tr"), cell = node("td");
        r.appendChild(node("td", g.text || "Not read", g.text ? "docai-review-source-value" : "text-muted"));
        // The count, then which containers: the first 2 numbers, the rest as "+N more" (all of them in its tooltip).
        var count = node("td", null, "text-muted");
        count.appendChild(node("div", containersText(g.count)));
        if (g.numbers.length) {
            var numbers = node("div", g.numbers.slice(0, 2).join(", "), "text-sm docai-review-type-numbers");
            if (g.numbers.length > 2) {
                var more = node("span", " +" + (g.numbers.length - 2) + " more", "docai-review-type-more");
                more.title = g.numbers.slice(2).join(", ");
                numbers.appendChild(more);
            }
            count.appendChild(numbers);
        }
        r.appendChild(count);
        if (current.found || readOnly) {   // found automatically: the check and how it was matched, like the other steps' found card
            var foundHow = current.how == "found" ? matchText(containerMatch(bills[index], g).method || current.method) : null;
            if (foundHow) { var check = node("i", null, "fa fa-check-circle docai-review-type-check"); check.setAttribute("aria-hidden", "true"); cell.appendChild(check); }
            cell.appendChild(node("span", name(current.value), "font-bold"));
            if (foundHow) cell.appendChild(node("span", foundHow, "docai-review-found-how"));
        }
        else {
            var candidates = containerMatch(bills[index], g).candidates, choice = node("div", null, "docai-review-type-choice"), searchRadio = null;
            // "Search all types" works like Search all on Shipper and the ports: a select2 box (type at least 2
            // characters), over the active container types.
            var searchBox = node("span", null, "docai-review-type-search");
            var select = node("select", null, "form-control input-sm");
            select.id = "slDocAiReview-containerType-" + k;
            select.setAttribute("aria-label", "Search all container types for " + (g.text || "containers with no type read"));
            var empty = node("option", "Select a container type"); empty.value = ""; select.appendChild(empty);
            if (current.how == "search" && current.value) {
                var picked = node("option", name(current.value)); picked.value = current.value.Id; picked.selected = true; select.appendChild(picked);
            }
            searchBox.appendChild(select);
            var jq = (window.$ && $.fn && $.fn.select2) ? $ : (jQuery.fn.select2 ? jQuery : null);
            // The box shows once "Search all types" is chosen; picking a suggestion clears and hides it.
            (jq || jQuery)(select).on("change", function () {
                if (!valid() || busy) return;
                var o = select.options[select.selectedIndex];
                current.value = select.value ? { Id: Number(select.value), Name: o.textContent } : null; current.how = "search";
                if (searchRadio) searchRadio.checked = true;
                refresh();
            });
            function clearSearch() { select.value = ""; if (jq) jq(select).trigger("change.select2"); }
            function showSearch(on) {
                searchBox.style.display = on ? "" : "none";
                if (on) { if (jq) jq(select).select2("open"); else select.focus(); }
            }
            if (jq) {
                jq(select).css({ width: "260px" }).select2({ dropdownParent: jq("#DocAiExtractModal"), minimumInputLength: 2, placeholder: "Select a container type",
                    ajax: { delay: 300, transport: function (params, success, failure) { return searchContainerTypes(index, params.data, success, failure); },
                        processResults: function (r) { return r; } } });
            }
            function radio(t, text, group) {
                var label = node("label", null, "radio-inline"), input = node("input");
                input.type = "radio"; input.name = "rbDocAiReview-containerType-" + k; input.value = t == null ? "" : t.Id;
                input.checked = t == null ? current.how == "search" : current.how == "suggested" && !!current.value && current.value.Id == t.Id;
                input.onchange = function () {
                    if (!valid() || busy) return;
                    if (t == null) { current.how = "search"; current.value = null; clearSearch(); showSearch(true); }
                    else { current.value = t; current.how = "suggested"; clearSearch(); showSearch(false); }
                    refresh();
                };
                label.appendChild(input); label.appendChild(document.createTextNode(" " + text));
                group.appendChild(label);
                return input;
            }
            if (candidates.length) {
                var suggested = node("div", null, "docai-review-type-group");
                suggested.setAttribute("role", "group"); suggested.setAttribute("aria-label", "Suggested matches");
                candidates.forEach(function (t) { radio(t, name(t), suggested); });
                choice.appendChild(suggested);
                choice.appendChild(node("span", null, "docai-review-type-divider"));
                var search = node("div", null, "docai-review-type-group");
                searchRadio = radio(null, "Search all types", search);
                if (current.how != "search") searchBox.style.display = "none";   // shown once "Search all types" is chosen
                search.appendChild(searchBox);
                choice.appendChild(search);
            } else choice.appendChild(searchBox);
            cell.appendChild(choice);
        }
        r.appendChild(cell);
        tbody.appendChild(r);
    }
    function containers(index) {
        var b = bills[index], n = DocAiReview_Steps.length, readOnly = finished(b), continueButton = null;
        if (!readOnly && !b.containerMatching) {   // match on the server first, then show
            request("ResolveReferences", { BillReviewId: b.id, ExpectedVersion: b.version, StepKey: DocAiReview_ContainerStep }, function (r) {
                b.version = r.Version; applyContainers(b, r); containers(index);
            });
            return;
        }
        clear(); top(); dialogFooter(false); uploadArea(false);
        var groups = containerGroups(b), choices = groups.map(function (g) { return containerChoice(index, g); });
        var allFound = choices.every(function (c) { return c.found; });
        function refresh() { if (continueButton) continueButton.disabled = !readOnly && choices.some(function (c) { return !c.value; }); }

        var title = groups.length > 1 ? "Container Types" : "Container Type";
        var body = panel(root, (allFound || readOnly ? title : "Match " + title) + " \u00b7 Step " + (n + 1) + " of " + stepCount(b), stepper(n, b));
        body.parentNode.firstChild.className += " docai-review-stepper-heading";
        if (!allFound && !readOnly) body.appendChild(node("p", "Types matched exactly are filled in. For the others, choose a suggested match or search all types.", "text-muted"));
        var table = node("table", null, "table text-sm m-b-none docai-review-types"), head = node("thead"), tr = node("tr");
        ["Read from B/L", "Containers", "Container type"].forEach(function (h) { var th = node("th", h); th.setAttribute("scope", "col"); tr.appendChild(th); });
        head.appendChild(tr); table.appendChild(head);
        var tbody = node("tbody"); table.appendChild(tbody);
        groups.forEach(function (g, k) { containerRow(tbody, index, g, k, choices[k], readOnly, refresh); });
        body.appendChild(table);

        billDetails(root, b, null, index);
        footer(function (right) {
            button(right, "Back", null, "btn btn-default btn-sm", function () { step(index, DocAiReview_Steps.length - 1); });
            continueButton = button(right, "Continue", null, "btn btn-primary btn-sm m-l-xs", function () {
                saveContainers(index, function () { review(index); });
            });
        });
        refresh();
        showCarried();
    }

    // ---- review ------------------------------------------------------------------------------------------------
    function review(index) {
        clear(); top(); dialogFooter(false); uploadArea(false);
        var b = bills[index];
        var confirmed = finished(b);   // Phase 2 done (Confirmed or Completed): read-only
        var body = panel(root, "Review · BL " + b.blNumber, stepper(stepCount(b), b));
        body.parentNode.firstChild.className += " docai-review-stepper-heading";
        var table = node("table", null, "table text-sm m-b-none"), head = node("thead"), tr = node("tr");
        ["", "From the B/L", "Selected", "How"].forEach(function (h) { tr.appendChild(node("th", h)); });
        head.appendChild(tr); table.appendChild(head);
        var tbody = node("tbody"); table.appendChild(tbody);
        DocAiReview_Steps.forEach(function (s) {
            var c = choice(index, s), m = matching(b, s), r = node("tr");
            r.appendChild(node("td", s.title, "font-bold"));
            r.appendChild(node("td", m.searchValue || ((b.saved || {})[s.key] || {}).searchValue || (s.source ? b[s.source] : null) || "\u2014"));
            r.appendChild(node("td", name(c.value)));
            var how = node("td"); if (c.value) how.appendChild(node("span", howText(c.how, m.method || ((b.saved || {})[s.key] || {}).method), howLabel(c.how, m.method || ((b.saved || {})[s.key] || {}).method)));
            r.appendChild(how); tbody.appendChild(r);
        });
        // One row per container type read from the B/L (Step 5).
        containerGroups(b).forEach(function (g, i, all) {
            var c = containerChoice(index, g), r = node("tr");
            r.appendChild(node("td", "Container type" + (all.length > 1 ? " " + (i + 1) : ""), "font-bold"));
            r.appendChild(node("td", (g.text || "\u2014") + " \u00b7 " + containersText(g.count)));
            r.appendChild(node("td", name(c.value)));
            var how = node("td"); if (c.value) how.appendChild(node("span", howText(c.how, containerMatch(b, g).method || c.method), howLabel(c.how, containerMatch(b, g).method || c.method)));
            r.appendChild(how); tbody.appendChild(r);
        });
        body.appendChild(table);

        // Review shows only the matches; the bill's details are on the next step (Phase 3).
        footer(function (right) {
            button(right, "Back", null, "btn btn-default btn-sm", function () { if (hasContainers(b)) containers(index); else step(index, DocAiReview_Steps.length - 1); });   // the previous step (read-only once confirmed)
            // Already confirmed (reached with Back from Phase 3): the way forward is Phase 3 again, not Confirm.
            if (confirmed) { button(right, "Continue", null, "btn btn-primary btn-sm m-l-xs", function () { create(index); }); return; }
            // The choices were saved step by step (SubmitReferenceStep); Confirm completes them on the server, which also
            // remembers the B/L's wording for the records chosen (remember), to match it next time.
            function confirm(remember) {
                jQuery(root).children(".alert").remove();   // an earlier attempt's message
                request("ConfirmReferences", { BillReviewId: b.id, ExpectedVersion: b.version, RememberAlias: remember },
                    function (r) {   // end of Phase 2: on to Phase 3
                        b.version = r.Version || b.version; b.status = r.ReviewStatus || "ReferencesConfirmed";
                        create(index);
                    }, false, function (e) {
                        // Refused because a step is missing or its saved choice is no longer valid: forget those
                        // choices and open the first such step, matched again, with the server's message on it.
                        var steps = affectedSteps(e), types = affectedContainers(index, e);
                        steps.forEach(function (s) { forget(index, s); });
                        if (types.length) forgetContainers(index, types);
                        if (steps.length) { carried = e; step(index, DocAiReview_Steps.indexOf(steps[0])); }
                        else if (types.length) { carried = e; containers(index); }
                        else { if (aliasConflict(e)) offerConfirm(); top(); }   // other refusals stay on Review with the message
                    });
            }
            // The wording is already linked to another record: say so plainly and let the user confirm without it.
            function offerConfirm() {
                jQuery(root).children(".alert").remove();
                var alert = node("div", null, "alert alert-warning");
                alert.appendChild(node("div", "Some wording on this B/L is already linked to a different record, or that link was turned off.", "font-bold"));
                alert.appendChild(node("div", "You can still confirm the bill with the records you selected. Its wording won't be remembered for next time."));
                button(alert, "Confirm without remembering", null, "btn btn-default btn-sm m-t-sm", function () { confirm(false); });
                root.insertBefore(alert, root.firstChild);
            }
            button(right, "Confirm", "fa-check", "btn btn-primary btn-sm m-l-xs", function () { confirm(true); });
        });
        showCarried();
    }

    // ---- phase 3: create the house B/L -------------------------------------------------------------------------
    // The bill of lading's details. Complete calls CompleteBill, which validates the bill and inserts the
    // house B/L: a success message when it passes (completed()); otherwise the service's messages (and field issues) stay on this screen.
    // CompleteBill on a bill that is already completed returns the same result, so a retry is safe.
    function create(index) {
        clear(); top(); dialogFooter(false); uploadArea(false);
        var b = bills[index];
        // The bill of lading's details after resolving: the shipper, consignee and ports show the records chosen in
        // the steps (a field that differs from the B/L is marked Passed and highlighted).
        var resolved = {};
        DocAiReview_Steps.forEach(function (s) {
            var c = state.choices[index + "." + s.key];
            if (c && c.value) resolved[s.source] = name(c.value);
        });
        resolved.containerTypes = [];   // by the container's position in the bill
        containerGroups(b).forEach(function (g) {
            var c = containerChoice(index, g);
            if (c.value) g.indexes.forEach(function (i) { resolved.containerTypes[i] = name(c.value); });
        });
        billDetails(root, b, resolved);
        if (b.status == DocAiReview_CompletedStatus) completed(b);   // reopened after Complete: done, nothing left to do here
        footer(function (right) {
            button(right, "Back", null, "btn btn-default btn-sm", function () { review(index); });
            if (b.status == DocAiReview_CompletedStatus) return;
            var complete = button(right, "Complete", "fa-check", "btn btn-primary btn-sm m-l-xs", function () {
                jQuery(root).children(".alert").remove();   // an earlier attempt's message
                request("CompleteBill", { BillReviewId: b.id, ExpectedVersion: b.version }, function (r) {
                    b.version = r.Version || b.version; b.status = r.ReviewStatus || b.status;
                    if (r.OperationCode) b.operationCode = r.OperationCode;
                    var done = completed(b);   // validation passed, house inserted
                    complete.disabled = true; top(); reveal(done);
                    DocAiReview_HouseAdded();   // refresh Connected Houses like manual Add House
                }, false, function () { top(); });
            });
        });
    }

    // Complete succeeded: what happened (the house B/L exists now, with its code when the service gave it),
    // in the theme's success alert, like the found card.
    function completed(b) {
        var box = node("div", null, "alert alert-success clearfix docai-review-done"), text = node("div", null, "docai-review-found-text");
        var icon = node("i", null, "fa fa-check-circle pull-left docai-review-found-icon");
        box.setAttribute("role", "status"); icon.setAttribute("aria-hidden", "true"); box.appendChild(icon);
        text.appendChild(node("div", "House bill of lading created", "font-bold"));
        text.appendChild(node("div", "B/L " + (b.blNumber || "") + " was added as a new house" + (b.operationCode ? " (" + b.operationCode + ")" : "")
            + ".", "m-t-xs"));
        box.appendChild(text);
        root.insertBefore(box, root.firstChild);
        return box;
    }
    // Bring the success message into view after Complete, whichever element scrolls (the dialog or the page), and
    // move focus to it so keyboard and screen-reader users land on it too.
    function reveal(box) {
        box.setAttribute("tabindex", "-1");
        try { box.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (e) { box.scrollIntoView(true); }
        try { box.focus({ preventScroll: true }); } catch (e) { box.focus(); }
    }

    dialogFooter(false); uploadArea(true);
    loadList();
    return root;
}

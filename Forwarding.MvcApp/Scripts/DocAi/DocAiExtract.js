// "Extract with AI" dialog of the Houses tab (Views/DocAi/_ExtractWithAiModal.cshtml, Controllers/DocAi/DocAiController.cs).
// Choose a PDF, JPEG, PNG or TIFF -> AUTO -> review the extracted bills and confirm customer references.
// States: empty | chosen | reading | done | failed.

var DocAiExtract_IntentId = null;
var DocAiExtract_Uploading = false;
var DocAiExtract_Generation = 0;
var DocAiExtract_State = "empty";
var DocAiExtract_Doc = null;            // what the server last said about the document (DocAiController.Describe)
var DocAiExtract_PollTimer = null;
var DocAiExtract_WaitTimer = null;
var DocAiExtract_PollStarted = 0;
var DocAiExtract_PollActive = false;
var DocAiExtract_PollRequest = null;
var DocAiExtract_PollGeneration = 0;
var DocAiExtract_MaxBytes = 20 * 1024 * 1024;
// Loading messages while a document is read: the first is shown once, the others loop until the read ends.
var DocAiExtract_LoadingMessages = [
    "Uploading your document...",
    "Reading your document...",
    "Identifying the document type...",
    "Finding Bills of Lading in your document...",
    "Extracting your bill details...",
    "Checking containers and totals...",
    "Preparing your results..."
];
var DocAiExtract_LoadingInterval = 5000;   // next message
var DocAiExtract_LoadingStep = 0;
var DocAiExtract_LoadingTimer = null;
var DocAiUsage_Exhausted = false;       // page balance used up (DocAiUsage_Toolbar): Read stays disabled
var DocAiExtract_FileSize = null;       // bytes of the chosen file, for the file card (unknown for a reopened document)
var DocAiExtract_OperationID = null;    // the operation the dialog was last opened on (DocAiExtract_Open)

function DocAiExtract_Open() {
    DocAiUsage_State();
    var pOperationID = $("#hOperationID").val();
    if (pOperationID == undefined || pOperationID == "" || pOperationID == "0") {
        DocAiExtract_Generation++;
        swal("Sorry", "Save the operation first.");
        return;
    }
    // Reopened on the same operation with the latest upload not on the server yet: a file chosen but not read, a
    // file still uploading, or a Read that failed before the server took it. Keep that file on screen instead of
    // going back to the operation's older document (Latest); an upload in progress is still shown when it answers.
    var pending = DocAiExtract_Uploading || DocAiExtract_State == "chosen"
        || (DocAiExtract_State == "failed" && !(DocAiExtract_Doc && DocAiExtract_Doc.localId));
    if (pOperationID == DocAiExtract_OperationID && pending && document.getElementById("fileDocAi").files.length > 0) {
        DocAiExtract_Render(DocAiExtract_State);
        jQuery("#DocAiExtractModal").modal("show");
        return;
    }
    DocAiExtract_OperationID = pOperationID;
    DocAiExtract_Generation++;
    DocAiExtract_StopPolling();
    DocAiExtract_ClearFile();
    DocAiExtract_Doc = null;

    DocAiExtract_Render("empty");
    jQuery("#DocAiExtractModal").modal("show");      // jQuery, not $: like the rest of the solution, where $ can be another copy without Bootstrap

    // reopen on the operation's newest document, if it has one
    var generation = DocAiExtract_Generation;
    $.ajax({
        type: "GET",
        url: strServerURL + "/api/DocAi/Latest",
        data: { pOperationID: pOperationID },
        dataType: "json",
        success: function (pDoc) { if (generation != DocAiExtract_Generation) return; if (pDoc && pDoc.exists) DocAiExtract_Show(pDoc); },
        error: function () { if (generation != DocAiExtract_Generation) return; /* the dialog still works for a new file */ }
    });
}

function DocAiExtract_FileChosen(pInput) {
    var file = pInput.files && pInput.files.length > 0 ? pInput.files[0] : null;
    if (file == null) return;
    DocAiExtract_IntentId = DocAiExtract_NewIntentId();
    DocAiExtract_Generation++;
    var extension = file.name.split(".").pop().toLowerCase();
    if ($.inArray(extension, ["pdf", "jpg", "jpeg", "png", "tif", "tiff"]) < 0) {
        swal("Sorry", "Choose a PDF, JPEG, PNG or TIFF bill of lading or cargo manifest.");
        DocAiExtract_ClearFile();
        return;
    }
    if (file.size > DocAiExtract_MaxBytes) {
        swal("Sorry", "The file is over 20 MB.");
        DocAiExtract_ClearFile();
        return;
    }
    DocAiExtract_StopPolling();
    $("#txtDocAiFileName").val(DocAiExtract_SingleLine(file.name));
    DocAiExtract_FileSize = file.size;
    DocAiExtract_Doc = null;

    DocAiExtract_Render("chosen");
}

function DocAiExtract_Remove() {
    DocAiExtract_Generation++;
    DocAiExtract_StopPolling();
    DocAiExtract_ClearFile();
    DocAiExtract_Doc = null;

    DocAiExtract_Render("empty");
}

var DocAiExtract_Cancelling = false;
function DocAiExtract_CanCancel() {
    var doc = DocAiExtract_Doc;
    if (DocAiExtract_State != "reading" || !doc || !doc.localId || DocAiExtract_Uploading) return false;
    if (doc.sendState == "waiting to send") return !!doc.nextSubmitAt;
    return DocAiExtract_PollActive && new Date().getTime() - DocAiExtract_PollStarted >= 180000;
}
function DocAiExtract_Cancel() {
    if (DocAiExtract_Cancelling || !DocAiExtract_CanCancel()) return;
    var localId = DocAiExtract_Doc.localId, generation = DocAiExtract_Generation;
    swal({ title: "Cancel", text: $("#btnDocAiCancel").attr("data-confirm"), type: "warning", showCancelButton: true }, function (confirmed) {
        if (!confirmed || generation != DocAiExtract_Generation || DocAiExtract_Cancelling) return;
        DocAiExtract_Cancelling = true;
        $("#btnDocAiCancel").prop("disabled", true);
        $.ajax({ type: "POST", url: strServerURL + "/api/DocAi/Cancel?" + $.param({ pOperationID: $("#hOperationID").val(), pLocalId: localId }),
            dataType: "json",
            success: function () { if (generation == DocAiExtract_Generation) DocAiExtract_Remove(); },
            error: function () { if (generation == DocAiExtract_Generation) swal("Sorry", "Could not stop waiting. Please try again."); },
            complete: function () { DocAiExtract_Cancelling = false; $("#btnDocAiCancel").prop("disabled", false); }
        });
    });
}

function DocAiExtract_Read() {
    if (DocAiExtract_Uploading) return;
    DocAiExtract_Generation++;
    var input = document.getElementById("fileDocAi");
    if (!input.files || input.files.length == 0) {
        swal("Sorry", "Choose the file again, then click Read.");
        return;
    }
    if (!DocAiExtract_IntentId) DocAiExtract_IntentId = DocAiExtract_NewIntentId();
    var formData = new FormData();
    formData.append("clientRequestId", DocAiExtract_IntentId);
    formData.append("file", input.files[0]);
    formData.append("pOperationID", $("#hOperationID").val());

    DocAiExtract_Render("reading");
    var generation = DocAiExtract_Generation;
    DocAiExtract_Uploading = true;
    $.ajax({
        complete: function () { DocAiExtract_Uploading = false; DocAiUsage_State(); },
        type: "POST",
        url: strServerURL + "/api/DocAi/Read",
        data: formData,
        contentType: false,
        processData: false,
        dataType: "json",
        success: function (pDoc) { if (generation != DocAiExtract_Generation) return; DocAiExtract_Show(pDoc); },
        error: function (jqXHR) { if (generation != DocAiExtract_Generation) return; DocAiExtract_ShowError(jqXHR); }
    });
}

// One answer of the server: draw it, and keep polling while the document is being read.
function DocAiExtract_Show(pDoc) {
    if (pDoc.state == "cancelled") { DocAiExtract_Remove(); return; }
    if (pDoc.state == "done" && pDoc.resultType != "bill-of-lading.v1" && pDoc.resultType != "cargo-manifest.v1")
        pDoc = { state: "failed", localId: pDoc.localId, fileName: pDoc.fileName };
    if (pDoc.errorCode == "QUOTA_EXHAUSTED") DocAiExtract_IntentId = null; // next Read is a new submission after renewal
    DocAiExtract_Doc = pDoc;
    if (pDoc.fileName && $("#txtDocAiFileName").val() == "") $("#txtDocAiFileName").val(DocAiExtract_SingleLine(pDoc.fileName));
    if (pDoc.state == "done") {
        DocAiExtract_StopPolling();
        DocAiUsage_State();
        DocAiExtract_Render("done");
    }
    else if (pDoc.state == "failed") {
        DocAiExtract_StopPolling();
        DocAiUsage_State();
        DocAiExtract_Render("failed");
    }
    else {
        DocAiExtract_Render("reading");
        DocAiExtract_StartPolling();
    }
}

function DocAiExtract_ShowError(jqXHR) {
    var message = null;
    try { message = JSON.parse(jqXHR.responseText).message; } catch (e) { }
    // no response at all (status 0) is a connection problem; otherwise keep the HTTP status for Details
    DocAiExtract_Doc = { state: "failed", errorMessage: message, errorCode: jqXHR && jqXHR.status ? "HTTP_" + jqXHR.status : "NETWORK" };
    DocAiExtract_StopPolling();
    DocAiExtract_Render("failed");
}

function DocAiExtract_StartPolling() {
    if (!DocAiExtract_PollActive || DocAiExtract_PollGeneration != DocAiExtract_Generation) {
        DocAiExtract_StopPolling();
        DocAiExtract_PollActive = true;
        DocAiExtract_PollGeneration = DocAiExtract_Generation;
        DocAiExtract_PollStarted = new Date().getTime();
        var generation = DocAiExtract_Generation;
        DocAiExtract_WaitTimer = setTimeout(function () {
            DocAiExtract_WaitTimer = null;
            if (generation == DocAiExtract_Generation && DocAiExtract_State == "reading") DocAiExtract_ShowReadingStatus();
        }, 180000);
    }
    DocAiExtract_SchedulePoll();
}

function DocAiExtract_PollDelay() {
    var elapsed = new Date().getTime() - DocAiExtract_PollStarted;
    return elapsed < 60000 ? 5000 : elapsed < 180000 ? 10000 : 30000;
}

function DocAiExtract_SchedulePoll() {
    if (!DocAiExtract_PollActive || document.hidden || DocAiExtract_PollRequest || DocAiExtract_PollTimer != null) return;
    DocAiExtract_PollTimer = setTimeout(function () {
        DocAiExtract_PollTimer = null;
        DocAiExtract_Poll();
    }, DocAiExtract_PollDelay());
}

function DocAiExtract_StopPolling() {
    if (DocAiExtract_WaitTimer != null) clearTimeout(DocAiExtract_WaitTimer);
    DocAiExtract_WaitTimer = null;
    DocAiExtract_PollActive = false;
    if (DocAiExtract_PollTimer != null) clearTimeout(DocAiExtract_PollTimer);
    DocAiExtract_PollTimer = null;
    // Keep the outstanding request until complete, even across generations.
}

function DocAiExtract_Poll() {
    if (!DocAiExtract_PollActive || DocAiExtract_PollGeneration != DocAiExtract_Generation
        || !$("#DocAiExtractModal").hasClass("in") || DocAiExtract_Doc == null || !DocAiExtract_Doc.localId) {
        DocAiExtract_StopPolling();
        return;
    }
    if (document.hidden || DocAiExtract_PollRequest) return;
    var localId = DocAiExtract_Doc.localId;
    var generation = DocAiExtract_Generation;
    var request = {};
    DocAiExtract_PollRequest = request;
    $.ajax({
        type: "GET",
        url: strServerURL + "/api/DocAi/Status",
        timeout: 45000, // the server refresh has a 30 s budget; a broken connection must also complete
        data: { pOperationID: $("#hOperationID").val(), pLocalId: localId },
        dataType: "json",
        success: function (pDoc) { if (generation != DocAiExtract_Generation || !DocAiExtract_Doc || localId != DocAiExtract_Doc.localId) return; if (DocAiExtract_PollActive && pDoc && pDoc.localId == localId) DocAiExtract_Show(pDoc); },
        error: function () { if (generation != DocAiExtract_Generation || !DocAiExtract_Doc || localId != DocAiExtract_Doc.localId) return; /* complete schedules the retry */ },
        complete: function () {
            if (DocAiExtract_PollRequest === request) DocAiExtract_PollRequest = null;
            DocAiExtract_SchedulePoll();
        }
    });
}

function DocAiExtract_ReadingStatus() {
    if (DocAiExtract_Doc && DocAiExtract_Doc.sendState == "waiting to send") {
        if (DocAiExtract_Doc.nextSubmitAt) {
            var time = new Date(DocAiExtract_Doc.nextSubmitAt);
            return (DocAiExtract_Doc.errorCode == "NETWORK" ? "The reading service can't be reached right now. We'll try again at " : "Your document is waiting to be sent. We'll send it at ")
                + (isNaN(time.getTime()) ? DocAiExtract_SingleLine(DocAiExtract_Doc.nextSubmitAt) : time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))
                + ". It's saved, so you can close this dialog.";
        }
        return "Saved. Waiting to send your document. You can close this dialog; your document is saved.";
    }
    if (DocAiExtract_PollActive && new Date().getTime() - DocAiExtract_PollStarted >= 180000)
        return "We're still reading your document. Your result will appear here when ready.";
    // Users see progress only; how the result arrives (webhook or polling) is not shown to them.
    return DocAiExtract_LoadingMessages[DocAiExtract_LoadingStep];
}

function DocAiExtract_StartLoadingMessages() {
    DocAiExtract_StopLoadingMessages();
    DocAiExtract_LoadingStep = 0;
    var generation = DocAiExtract_Generation;
    DocAiExtract_LoadingTimer = setInterval(function () {
        if (generation != DocAiExtract_Generation) return;
        if (DocAiExtract_State != "reading") { DocAiExtract_StopLoadingMessages(); return; }
        // the next message; after the last one, back to the second (the upload is not repeated)
        DocAiExtract_LoadingStep = DocAiExtract_LoadingStep >= DocAiExtract_LoadingMessages.length - 1 ? 1 : DocAiExtract_LoadingStep + 1;
        DocAiExtract_ShowReadingStatus();
    }, DocAiExtract_LoadingInterval);
}

// The current loading message, centered in the dialog with a spinner (the same icon as the Reading... button).
function DocAiExtract_ShowReadingStatus() {
    $("#btnDocAiCancel").toggleClass("hide", !DocAiExtract_CanCancel());
    var status = document.getElementById("pDocAiStatus");
    if (!status) return;
    status.className = "m-t m-b text-muted text-center";
    while (status.firstChild) status.removeChild(status.firstChild);
    status.appendChild(DocAiExtract_Node("i", null, "fa fa-spinner fa-spin docai-status-spinner"));   // colour: _ExtractWithAiModal.cshtml
    status.appendChild(document.createTextNode(" " + DocAiExtract_ReadingStatus()));
}

function DocAiExtract_StopLoadingMessages() {
    if (DocAiExtract_LoadingTimer != null) clearInterval(DocAiExtract_LoadingTimer);
    DocAiExtract_LoadingTimer = null;
}

function DocAiExtract_NewIntentId() {
    var bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    var hex = Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

function DocAiExtract_ClearFile() {
    DocAiExtract_IntentId = null;
    DocAiExtract_FileSize = null;
    $("#fileDocAi").val("");
    $("#txtDocAiFileName").val("");
    $("#btnDocAiRead").prop("disabled", true);
    if (document.getElementById("fileDocAi")) DocAiExtract_RenderUpload();   // back to the drop zone, also after a rejected file
}

// What went wrong and what to do, in plain words. Codes and technical text go to DocAiExtract_FailureDetails.
function DocAiExtract_FailureMessage(doc) {
    var code = doc && doc.errorCode != null ? String(doc.errorCode) : "";
    switch (code) {
        case "CANCELLED": return "";
        case "QUOTA_EXHAUSTED": return DocAiUsage_QuotaText(doc);
        case "UNCLASSIFIED": return "This file doesn't look like a bill of lading or a cargo manifest. Check the file, then choose another one.";
        case "TOO_MANY_PAGES": return "This file has more pages than can be read at once. Split it into smaller files and read each one.";
        case "FILE_TOO_LARGE": case "HTTP_413": case "413":
            return "This file is too large to read. Choose a file of up to 20 MB.";
        case "UNSUPPORTED_FILE_TYPE": case "HTTP_415": case "415":
            return "This type of file can't be read. Choose a PDF, JPEG, PNG or TIFF file.";
        case "INVALID_DOCUMENT": return "This file couldn't be opened. It may be damaged or password-protected. Try another copy of it.";
        case "NETWORK": return "We couldn't reach the server. Check your connection, then click Read again.";
        default: return "Something went wrong while reading this document. Please try again in a few minutes. If it keeps happening, contact support.";
    }
}
// For support: the code and the service's own message, shown only when the user opens "Details".
function DocAiExtract_FailureDetails(doc) {
    if (!doc || (doc.errorCode == "QUOTA_EXHAUSTED" || doc.errorCode == "CANCELLED")) return null;
    var parts = [];
    if (doc.errorCode != null && doc.errorCode !== "") parts.push("Error code: " + String(doc.errorCode));
    if (doc.errorMessage) parts.push(DocAiExtract_SingleLine(doc.errorMessage));
    return parts.length ? parts.join(" · ") : null;
}

function DocAiExtract_Render(pState) {
    var wasReading = DocAiExtract_State == "reading";
    DocAiExtract_State = pState;
    var reading = pState == "reading";
    $("#btnDocAiCancel").toggleClass("hide", !DocAiExtract_CanCancel());
    if (reading && !wasReading) DocAiExtract_StartLoadingMessages();   // polling re-renders "reading": keep the current message
    else if (!reading) DocAiExtract_StopLoadingMessages();
    var chosen = document.getElementById("fileDocAi").files.length > 0;

    // The labels come from App_Resources through the button's data-label-* attributes (Views/DocAi/_ExtractWithAiModal.cshtml).
    var readButton = $("#btnDocAiRead").prop("disabled", reading || !chosen || DocAiUsage_Exhausted);
    readButton.empty().append($("<i></i>").addClass(reading ? "fa fa-spinner fa-spin" : "fa fa-magic"))
        .append(document.createTextNode("\u00a0" + (readButton.attr(reading ? "data-label-reading" : "data-label-read") || (reading ? "Reading..." : "Read"))));
    DocAiExtract_RenderUpload();
    $("#btnDocAiCompare").prop("disabled", true);         // phase 2

    var manifest = DocAiExtract_Doc && DocAiExtract_Doc.resultType == "cargo-manifest.v1";
    var status = "", statusClass = "text-muted";
    if (pState == "chosen") status = "Ready to read.";
    else if (reading) status = DocAiExtract_ReadingStatus();
    else if (pState == "done")
        status = DocAiExtract_Doc && DocAiExtract_Doc.completedAt ? "Read on " + DocAiExtract_Doc.completedAt + "." : "";
    else if (pState == "failed") {
        statusClass = "text-danger";
        status = DocAiExtract_FailureMessage(DocAiExtract_Doc);
    }
    DocAiUsage_Replace("docAiQuotaContact", pState == "failed" && DocAiExtract_Doc && DocAiExtract_Doc.errorCode == "QUOTA_EXHAUSTED" ? DocAiUsage_Contact(DocAiUsage_Support()) : null);
    var skippedNotice = DocAiUsage_SkippedNotice(DocAiExtract_Doc);
    if (skippedNotice) status += " " + skippedNotice.textContent;
    var notice = DocAiExtract_ModelChangedNotice(DocAiExtract_Doc);
    if (notice) status += " " + notice.textContent;
    $("#pDocAiStatus").attr("class", "m-t-sm m-b-sm " + statusClass).text(status);
    var failureDetails = pState == "failed" ? DocAiExtract_FailureDetails(DocAiExtract_Doc) : null;
    if (failureDetails) {   // the code stays out of the message; a small "Details" link shows it for support
        var statusLine = document.getElementById("pDocAiStatus"), more = DocAiExtract_Node("small", failureDetails, "text-muted hide");
        var toggle = DocAiExtract_Node("a", "Details", "m-l-xs"); toggle.href = "#"; toggle.setAttribute("aria-expanded", "false");
        toggle.onclick = function () {
            var open = more.className.indexOf("hide") >= 0;
            more.className = "text-muted" + (open ? "" : " hide"); toggle.textContent = open ? "Hide details" : "Details";
            toggle.setAttribute("aria-expanded", String(open)); return false;
        };
        statusLine.appendChild(document.createTextNode(" ")); statusLine.appendChild(toggle);
        statusLine.appendChild(DocAiExtract_Node("br")); statusLine.appendChild(more);
    }
    if (reading) DocAiExtract_ShowReadingStatus();
    $("#btnDocAiCompare").toggleClass("hide", !!manifest);
    var details = document.getElementById("divDocAiDetails");
    while (details.firstChild) details.removeChild(details.firstChild);
    $("#DocAiExtractModal .modal-footer, #pDocAiStatus").add($("#txtDocAiFileName").closest(".row")).removeClass("hide");   // DocAiReview.js hides them on its own screens
    if (pState == "done" && DocAiExtract_Doc)
        details.appendChild(DocAiExtract_DetailsElement(DocAiExtract_Doc));
}

// Extracted values are assigned only via textContent or input.value, never parsed as HTML.
function DocAiExtract_SingleLine(value) {
    return String(value).replace(/\s*(?:\r\n|\r|\n)\s*/g, ", ");
}

// Upload area: drop zone without a file, file card (name, size, Change, Remove) with one; locked while reading.
function DocAiExtract_RenderUpload() {
    var reading = DocAiExtract_State == "reading";
    var hasFile = $("#txtDocAiFileName").val() != "";
    var chosen = document.getElementById("fileDocAi").files.length > 0;
    $("#btnDocAiRemove").toggleClass("hide", !hasFile).prop("disabled", reading);
    $("#lblDocAiChange").toggleClass("disabled", reading);
    $("#fileDocAi").prop("disabled", reading);
    $("#docAiUploadEmpty").toggleClass("hide", hasFile);
    $("#docAiFileCard").toggleClass("hide", !hasFile);
    $(".docai-upload").toggleClass("docai-busy", reading);
    $("#docAiFileName").text($("#txtDocAiFileName").val());
    var meta = [];
    if (chosen && DocAiExtract_FileSize != null) meta.push(DocAiExtract_FormatSize(DocAiExtract_FileSize));
    meta.push("PDF");
    $("#docAiFileMeta").text(meta.join(" · "));
}

function DocAiExtract_FormatSize(bytes) {
    return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
}

// Drag a PDF onto the drop zone: same path as choosing it with the file dialog (DocAiExtract_FileChosen).
jQuery(document).on("dragenter dragover", "#docAiDropZone", function (e) {
    e.preventDefault();
    if (!$(".docai-upload").hasClass("docai-busy")) $(this).addClass("docai-dragover");
});
jQuery(document).on("dragleave dragend", "#docAiDropZone", function () { $(this).removeClass("docai-dragover"); });
jQuery(document).on("drop", "#docAiDropZone", function (e) {
    e.preventDefault();
    $(this).removeClass("docai-dragover");
    var files = e.originalEvent && e.originalEvent.dataTransfer ? e.originalEvent.dataTransfer.files : null;
    var input = document.getElementById("fileDocAi");
    if (!files || !files.length || !input || input.disabled) return;
    try { input.files = files; } catch (ex) { swal("Sorry", "Click the upload area to choose the file."); return; }
    DocAiExtract_FileChosen(input);
});

function DocAiExtract_Node(tag, text, className) {
    var node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
}

// Model ids and mapping descriptions are always text nodes, including hostile service data.
function DocAiExtract_ModelChangedNotice(doc) {
    // Users only need to know the results were refreshed; which model or mapping changed is not shown to them.
    if (!doc || doc.runReason !== "ModelChanged" || (doc.changes && doc.changes.rereadSkipped == "QUOTA_EXHAUSTED")) return null;
    return DocAiExtract_Node("p", "These results were updated with an improved version of the document reader.", "text-info");
}

function DocAiExtract_DetailsElement(doc) {
    if (typeof DocAiReview_Element == "function") return DocAiReview_Element(doc);
    return DocAiExtract_Node("div", "Review is unavailable. Close the dialog and try again.", "alert alert-danger");
}

// Adapters retain original field paths for warning and metadata ownership.
jQuery(document).on("hide.bs.modal", "#DocAiExtractModal", function () { DocAiExtract_Generation++; DocAiExtract_StopPolling(); DocAiExtract_StopLoadingMessages(); });
jQuery(document).on("visibilitychange", function () {
    if (DocAiExtract_PollTimer != null) clearTimeout(DocAiExtract_PollTimer);
    DocAiExtract_PollTimer = null;
    if (!document.hidden && DocAiExtract_PollActive) DocAiExtract_Poll();
});

// New usage strings live together so a localized dictionary can replace them later.
var DocAiUsage_Text = {
    unavailable: "Usage is currently unavailable. Try again later.", loading: "Loading usage...",
    asOf: "Updated {0}", unlimited: "Unlimited plan",
    pagesRemaining: "pages remaining", granted: "of {0} granted", used: "Used", reserved: "Reserved", remaining: "Remaining",
    submittedTitle: "Submitted today", submittedOf: "of {0} pages", dailyReset: "Daily limit resets at midnight UTC",
    topUpTitle: "Last top-up", topUpPages: "{0} pages", noTopUp: "No top-up yet",
    unlimitedTotals: "Used: {0} pages / This month: {1} pages / Today: {2} pages (UTC day)",
    low: "Your AI page balance is almost finished: {0} pages left (warning at {1}). Contact {2} to renew.",
    exhausted: "Your AI page balance is exhausted. Contact {0} to renew or add pages.",
    toolbarExhausted: "AI page balance is exhausted. Contact {0} to renew.",
    toolbarLow: "AI page balance is almost finished: {0} pages left.",
    quota: "This document needs {0} pages, but only {1} are left. Contact {2} to renew.",
    quotaUnknown: "AI page balance is exhausted. Contact {0} to renew.",
    skipped: "Showing the previous result: the page balance is not enough to re-read it with the updated model.",
    months: "Monthly usage", monthColumns: ["Month", "Documents", "Pages"],
    recent: "Recent documents", recentColumns: ["File", "Pages", "User", "Date", "Status"],
    recentUnavailable: "Recent documents are currently unavailable.", empty: "No documents yet.",
    reusedDone: "Already read", reusedRunning: "Already reading", reusedFailed: "Duplicate \u00b7 original failed",
    reusedCancelled: "Duplicate \u00b7 original cancelled", reusedUnknown: "Duplicate", reusedPages: "{0} \u00b7 no charge",
    reusedTitle: "Same file already read for this operation \u2014 no extra pages charged.",
    sharedTitle: "Same file already read in another operation \u2014 result reused, no extra pages charged.",
    previousTitle: "Read the B/L data from a document"
};
function DocAiUsage_Format(key, values) {
    return DocAiUsage_Text[key].replace(/\{(\d+)\}/g, function (_, i) { return String(values[i] == null ? "?" : values[i]); });
}
function DocAiUsage_Support() {
    var modal = document.getElementById("DocAiUsageModal");
    function attr(key) { return modal ? modal.getAttribute("data-support-" + key) : null; }
    return { name: attr("name") || "IST", email: attr("email"), phone: attr("phone"), url: attr("url") };
}
function DocAiUsage_Link(value) {
    return typeof value == "string" && /^(https:\/\/|mailto:|tel:)/i.test(value.trim()) ? value.trim() : null;
}
// The message already names the support team; the block only adds working contact links (none: no block).
function DocAiUsage_Contact(support) {
    var root = DocAiExtract_Node("div", support.name || "IST", "docai-support"), links = 0;
    [[support.email, "mailto:"], [support.phone, "tel:"], [support.url, ""]].forEach(function (pair) {
        if (!pair[0]) return;
        var href = DocAiUsage_Link(pair[1] + pair[0]);
        if (!href) return;
        root.appendChild(DocAiExtract_Node("br"));
        var a = DocAiExtract_Node("a", pair[0]); a.setAttribute("href", href); root.appendChild(a); links++;
    });
    return links ? root : null;
}
function DocAiUsage_Banner(usage, support) {
    if (!usage || usage.quotaMode == "Unlimited" || usage.available === false || (usage.status != "Low" && usage.status != "Exhausted")) return null;
    var low = usage.status == "Low";
    var root = DocAiExtract_Node("div", DocAiUsage_Format(low ? "low" : "exhausted",
        low ? [usage.remaining, usage.warningAtPages, support.name] : [support.name]), "alert " + (low ? "alert-warning" : "alert-danger"));
    var contact = DocAiUsage_Contact(support); if (contact) root.appendChild(contact); return root;
}
function DocAiUsage_Replace(id, node) {
    var target = document.getElementById(id);
    if (!target) return;
    while (target.firstChild) target.removeChild(target.firstChild);
    if (node) target.appendChild(node);
}
function DocAiUsage_QuotaText(doc) {
    var q = doc.quota, support = DocAiUsage_Support();
    return q ? DocAiUsage_Format("quota", [q.requiredPages, q.availablePages, support.name]) : DocAiUsage_Format("quotaUnknown", [support.name]);
}
// Like ModelChanged: only C10's explicit submission binding carries this metadata.
function DocAiUsage_SkippedNotice(doc) {
    return doc && doc.changes && doc.changes.rereadSkipped == "QUOTA_EXHAUSTED"
        ? DocAiExtract_Node("p", DocAiUsage_Text.skipped, "text-info") : null;
}
function DocAiUsage_Toolbar(usage) {
    var exhausted = !!usage && usage.available === true && usage.status == "Exhausted";
    var low = !!usage && usage.available === true && usage.status == "Low";
    var note = exhausted ? DocAiUsage_Format("toolbarExhausted", [DocAiUsage_Support().name])
        : low ? DocAiUsage_Format("toolbarLow", [usage.remaining]) : "";
    // Extract with AI stays enabled when the balance is exhausted: the dialog is also where AI Usage lives. Read is disabled instead.
    DocAiUsage_Exhausted = exhausted;
    $("#btnDocAiExtract").attr("title", exhausted ? note : ($("#btnDocAiExtract").attr("data-default-title") || DocAiUsage_Text.previousTitle));
    if (exhausted) $("#btnDocAiRead").prop("disabled", true);
    else if (DocAiExtract_State == "chosen") $("#btnDocAiRead").prop("disabled", false);
    $("#docAiUsageNote").attr("class", exhausted ? "text-danger" : "text-warning").text(note);
    DocAiUsage_Replace("docAiExtractUsageBanner", DocAiUsage_Banner(usage, DocAiUsage_Support()));
}
var DocAiUsage_StateGeneration = 0;
function DocAiUsage_State() {
    if (!document.getElementById("btnDocAiExtract")) return;
    var generation = ++DocAiUsage_StateGeneration;
    $.ajax({ type: "GET", url: strServerURL + "/api/DocAi/UsageState", dataType: "json", cache: false,
        success: function (usage) { if (generation == DocAiUsage_StateGeneration) DocAiUsage_Toolbar(usage); },
        error: function () { if (generation == DocAiUsage_StateGeneration) DocAiUsage_Toolbar(null); } });
}
var DocAiUsage_MonthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function DocAiUsage_Number(value) {
    var n = Number(value); return value == null || isNaN(n) ? "?" : n.toLocaleString("en-US");
}
// pPart: "date" (Oct 1, 2026), "time" (3:00 PM) or nothing (Nov 8, 2026, 4:19 PM).
function DocAiUsage_Date(value, pPart) {
    var date = new Date(value); if (isNaN(date.getTime())) return "?";
    var dateText = date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    var timeText = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return pPart == "date" ? dateText : pPart == "time" ? timeText : dateText + ", " + timeText;
}
// "2026-11" -> "November 2026"; "2026-11-03 10:15" -> "Nov 3, 2026 \u00b7 10:15"; anything else is shown as sent.
function DocAiUsage_MonthName(value) {
    var m = /^(\d{4})-(\d{2})$/.exec(value || ""); return m ? DocAiUsage_MonthNames[Number(m[2]) - 1] + " " + m[1] : value;
}
function DocAiUsage_DocDate(value) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/.exec(value || "");
    return m ? DocAiUsage_MonthNames[Number(m[2]) - 1].slice(0, 3) + " " + Number(m[3]) + ", " + m[1] + " \u00b7 " + m[4] : value;
}
// Cells are text, or a DOM node (status label).
function DocAiUsage_Table(headings, rows) {
    var wrapper = DocAiExtract_Node("div", null, "table-responsive docai-usage-table"), table = DocAiExtract_Node("table", null, "table table-striped b-t b-light text-sm table-hover");
    var head = DocAiExtract_Node("thead"), tr = DocAiExtract_Node("tr"), body = DocAiExtract_Node("tbody");
    headings.forEach(function (h) { tr.appendChild(DocAiExtract_Node("th", h, "text-sm")); }); head.appendChild(tr); table.appendChild(head);
    rows.forEach(function (row) {
        var r = DocAiExtract_Node("tr");
        row.forEach(function (value) {
            var td = DocAiExtract_Node("td");
            if (value && value.nodeType) td.appendChild(value); else td.textContent = value == null ? "?" : String(value);
            r.appendChild(td);
        });
        body.appendChild(r);
    });
    table.appendChild(body); wrapper.appendChild(table); return wrapper;
}
function DocAiUsage_StatusLabel(status) {
    var kind = /complete|done|success/i.test(status) ? "success" : /fail|error/i.test(status) ? "danger" : "default";
    return DocAiExtract_Node("span", status == null ? "?" : status, "label label-" + kind);
}
function DocAiUsage_RecentStatus(d) {
    if (d.isDuplicate === true) {
        var text, kind = "default";
        switch (d.ownerStatus) {
            case "Completed": text = DocAiUsage_Text.reusedDone; kind = "info"; break;
            case "Pending":
            case "Submitted": text = DocAiUsage_Text.reusedRunning; kind = "info"; break;
            case "Failed": text = DocAiUsage_Text.reusedFailed; break;
            case "Cancelled": text = DocAiUsage_Text.reusedCancelled; break;
            default: text = DocAiUsage_Text.reusedUnknown; break;
        }
        var badge = DocAiExtract_Node("span", text, "label label-" + kind);
        badge.setAttribute("title", DocAiUsage_Text.reusedTitle);
        return badge;
    }
    if (d.isShared !== true) return DocAiUsage_StatusLabel(d.status);
    var sharedBadge;
    switch (d.status) {
        case "Completed":
            sharedBadge = DocAiExtract_Node("span", DocAiUsage_Text.reusedDone, "label label-info");
            break;
        case "Pending":
        case "Submitted":
            sharedBadge = DocAiExtract_Node("span", DocAiUsage_Text.reusedRunning, "label label-info");
            break;
        case "Failed":
            sharedBadge = DocAiUsage_StatusLabel(d.status);
            break;
        default:
            return DocAiUsage_StatusLabel(d.status);
    }
    sharedBadge.setAttribute("title", DocAiUsage_Text.sharedTitle);
    return sharedBadge;
}
function DocAiUsage_RecentPages(d) {
    if (d.isDuplicate === true) {
        return d.ownerStatus === "Completed" && d.ownerPages != null
            ? DocAiUsage_Format("reusedPages", [DocAiUsage_Number(d.ownerPages)]) : "\u2014";
    }
    if (d.isShared === true && (d.status === "Completed" || d.status === "Pending"
        || d.status === "Submitted" || d.status === "Failed")) {
        return d.pages != null ? DocAiUsage_Format("reusedPages", [DocAiUsage_Number(d.pages)]) : "\u2014";
    }
    return d.pages;
}
// parts: [value, extra progress-bar class, label]; the theme's grey bar background stands for what is left.
function DocAiUsage_Bar(className, parts, total) {
    var bar = DocAiExtract_Node("div", null, className);
    parts.forEach(function (p) {
        var n = Math.max(0, Number(p[0]) || 0), seg = DocAiExtract_Node("div", null, p[1] ? "progress-bar " + p[1] : "progress-bar");
        seg.style.width = (total ? Math.min(100, n / total * 100) : 0) + "%";
        seg.setAttribute("role", "progressbar"); seg.setAttribute("aria-valuenow", n); seg.setAttribute("aria-valuemin", 0); seg.setAttribute("aria-valuemax", total);
        if (p[2]) seg.setAttribute("aria-label", p[2]);
        bar.appendChild(seg);
    });
    return bar;
}
function DocAiUsage_Card(title, valueNodes, extraNodes) {
    var col = DocAiExtract_Node("div", null, "col-sm-6 m-b-sm"), card = DocAiExtract_Node("div", null, "docai-usage-card");
    card.appendChild(DocAiExtract_Node("div", title, "text-muted"));
    var value = DocAiExtract_Node("div", null, "m-t-sm");
    valueNodes.forEach(function (n) { value.appendChild(n); }); card.appendChild(value);
    extraNodes.forEach(function (n) { card.appendChild(n); });
    col.appendChild(card); return col;
}
function DocAiUsage_Element(u) {
    var root = DocAiExtract_Node("div");
    if (!u || u.available !== true) { root.appendChild(DocAiExtract_Node("p", DocAiUsage_Text.unavailable, "text-muted")); return root; }
    var banner = DocAiUsage_Banner(u, u.support || DocAiUsage_Support());
    if (banner) root.appendChild(banner);
    var months = u.months || [];
    if (u.quotaMode == "Unlimited") {
        root.appendChild(DocAiExtract_Node("h3", DocAiUsage_Text.unlimited, "font-bold"));
        var currentMonth = String(u.asOfUtc).slice(0, 7), thisMonth = 0;
        months.forEach(function (m) { if (m.month == currentMonth) thisMonth = m.chargedPages; });
        root.appendChild(DocAiExtract_Node("p", DocAiUsage_Format("unlimitedTotals", [u.used, thisMonth, u.chargedTodayPages])));
    } else {
        // Balance: "680 pages remaining ... of 1,000 granted", bar, legend
        var headline = DocAiExtract_Node("div", null, "clearfix");
        headline.appendChild(DocAiExtract_Node("span", DocAiUsage_Format("granted", [DocAiUsage_Number(u.granted)]), "pull-right text-muted m-t"));
        headline.appendChild(DocAiExtract_Node("span", DocAiUsage_Number(u.remaining), "docai-usage-big"));
        headline.appendChild(DocAiExtract_Node("span", DocAiUsage_Text.pagesRemaining, "text-muted"));
        root.appendChild(headline);
        var bars = { used: "", reserved: "progress-bar-warning" };   // the theme's own progress-bar colours
        root.appendChild(DocAiUsage_Bar("progress", [[u.used, bars.used, DocAiUsage_Text.used], [u.reserved, bars.reserved, DocAiUsage_Text.reserved]], Math.max(0, Number(u.granted) || 0)));
        var legend = DocAiExtract_Node("div", null, "text-sm");
        ["used", "reserved", "remaining"].forEach(function (key, i) {
            var entry = DocAiExtract_Node("span", null, i ? "m-l" : null), dot = DocAiExtract_Node("span", null, "docai-usage-dot");
            dot.className += " docai-usage-dot-" + key; entry.appendChild(dot);
            entry.appendChild(document.createTextNode(DocAiUsage_Text[key] + " "));
            entry.appendChild(DocAiExtract_Node("b", DocAiUsage_Number(u[key])));
            legend.appendChild(entry);
        });
        root.appendChild(legend);
        // Cards: Submitted today / Last top-up
        var cards = DocAiExtract_Node("div", null, "row m-t");
        cards.appendChild(DocAiUsage_Card(DocAiUsage_Text.submittedTitle,
            [DocAiExtract_Node("span", DocAiUsage_Number(u.submittedTodayPages), "h4 font-bold"),
             DocAiExtract_Node("span", " " + DocAiUsage_Format("submittedOf", [DocAiUsage_Number(u.dailyCap)]), "text-muted")],
            [DocAiUsage_Bar("progress docai-usage-thin", [[u.submittedTodayPages, bars.used]], Math.max(0, Number(u.dailyCap) || 0)),
             DocAiExtract_Node("div", DocAiUsage_Text.dailyReset, "text-muted")]));
        cards.appendChild(DocAiUsage_Card(DocAiUsage_Text.topUpTitle,
            u.lastTopUp ? [DocAiExtract_Node("span", DocAiUsage_Format("topUpPages", [DocAiUsage_Number(u.lastTopUp.pages)]), "h4 font-bold text-success")]
                        : [DocAiExtract_Node("span", DocAiUsage_Text.noTopUp, "text-muted")],
            u.lastTopUp ? [DocAiExtract_Node("div", DocAiUsage_Date(u.lastTopUp.recordedAtUtc, "date") + " \u00b7 " + DocAiUsage_Date(u.lastTopUp.recordedAtUtc, "time"), "text-muted m-t-sm")] : []));
        root.appendChild(cards);
    }
    // Monthly usage and Recent documents as tabs (Bootstrap nav-tabs, like the solution's other tabbed views).
    var monthsPane = DocAiExtract_Node("div");
    monthsPane.appendChild(DocAiUsage_Table(DocAiUsage_Text.monthColumns, months.map(function (m) { return [DocAiUsage_MonthName(m.month), DocAiUsage_Number(m.chargedDocuments), DocAiUsage_Number(m.chargedPages)]; })));
    var recentPane = DocAiExtract_Node("div");
    if (!u.recentDocuments) recentPane.appendChild(DocAiExtract_Node("p", DocAiUsage_Text.recentUnavailable));
    else if (!u.recentDocuments.length) recentPane.appendChild(DocAiExtract_Node("p", DocAiUsage_Text.empty));
    else recentPane.appendChild(DocAiUsage_Table(DocAiUsage_Text.recentColumns, u.recentDocuments.map(function (d) { return [d.fileName, DocAiUsage_RecentPages(d), d.user, DocAiUsage_DocDate(d.createdAt), DocAiUsage_RecentStatus(d)]; })));
    root.appendChild(DocAiUsage_Tabs([["months", DocAiUsage_Text.months, monthsPane], ["recent", DocAiUsage_Text.recent, recentPane]]));
    return root;
}
// Tabs: [[key, title, pane], ...]. The open tab is kept across Refresh (DocAiUsage_Tab); the first one opens by default.
var DocAiUsage_Tab = null;
function DocAiUsage_Tabs(tabs) {
    var wrap = DocAiExtract_Node("div", null, "m-t-lg"), nav = DocAiExtract_Node("ul", null, "nav nav-tabs"), content = DocAiExtract_Node("div", null, "tab-content docai-usage-tabs");
    nav.setAttribute("role", "tablist");
    var current = tabs.some(function (t) { return t[0] == DocAiUsage_Tab; }) ? DocAiUsage_Tab : tabs[0][0], items = [];
    function select(key) {
        DocAiUsage_Tab = key;
        items.forEach(function (it) {
            var on = it.key == key;
            it.li.className = on ? "active" : ""; it.pane.className = "tab-pane" + (on ? " active" : "");
            it.link.setAttribute("aria-selected", String(on));
        });
    }
    tabs.forEach(function (t) {
        var li = DocAiExtract_Node("li"), link = DocAiExtract_Node("a", t[1], "font-bold");
        link.href = "#"; link.setAttribute("role", "tab");
        link.onclick = function () { select(t[0]); return false; };
        li.appendChild(link); nav.appendChild(li);
        t[2].setAttribute("role", "tabpanel"); content.appendChild(t[2]);
        items.push({ key: t[0], li: li, link: link, pane: t[2] });
    });
    select(current);
    wrap.appendChild(nav); wrap.appendChild(content);
    return wrap;
}
var DocAiUsage_RefreshGeneration = 0;
// The AI Usage link next to Extract with AI opens its own dialog.
function DocAiUsage_Open() {
    // Title and Refresh come from App_Resources in Views/DocAi/_AiUsageModal.cshtml.
    jQuery("#DocAiUsageModal").modal("show"); DocAiUsage_Refresh();
}
function DocAiUsage_Refresh() {
    var generation = ++DocAiUsage_RefreshGeneration;
    DocAiUsage_Replace("docAiUsageBody", DocAiExtract_Node("p", DocAiUsage_Text.loading));
    $("#docAiUsageAsOf").text("");
    $.ajax({ type: "GET", url: strServerURL + "/api/DocAi/Usage", dataType: "json", cache: false,
        success: function (usage) {
            if (generation != DocAiUsage_RefreshGeneration) return;
            DocAiUsage_Replace("docAiUsageBody", DocAiUsage_Element(usage));
            $("#docAiUsageAsOf").text(usage.available ? DocAiUsage_Format("asOf", [DocAiUsage_Date(usage.asOfUtc)]) : "");
        }, error: function () { if (generation == DocAiUsage_RefreshGeneration) DocAiUsage_Replace("docAiUsageBody", DocAiUsage_Element(null)); } });
}
jQuery(document).on("hidden.bs.modal", "#DocAiUsageModal", function () { DocAiUsage_State(); });
jQuery(document).on("click", "#stepsShipments", function () { DocAiUsage_State(); });
if (document.getElementById && document.getElementById("btnDocAiExtract")) DocAiUsage_State();

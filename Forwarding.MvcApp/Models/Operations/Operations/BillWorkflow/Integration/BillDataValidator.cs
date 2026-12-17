using System;
using System.Collections.Generic;
using System.Data.SqlTypes;
using System.Globalization;
using System.Linq;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Extraction;
using BillWorkflow.Common.Validation;

namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    // Scanned-data rules only.
    public class BillDataValidator
    {
        private const decimal MaximumAmount = 9999999999.99999m;

        public List<ValidationIssue> Validate(BillOfLading bill)
        {
            var issues = new List<ValidationIssue>();
            if (bill == null)
            {
                AddIssue(issues, BillWorkflowCodes.InvalidBillShape, "", BillWorkflowMessages.BillUnreadable);
                return issues;
            }

            ValidateBillFields(bill, issues);
            ValidateContainers(bill, issues);
            return issues;
        }

        private static void ValidateBillFields(BillOfLading bill, List<ValidationIssue> issues)
        {
            ValidateText(bill.BillOfLadingNumber, "BillOfLadingNumber", 50, issues,
                BillWorkflowMessages.BillOfLadingNumberRequired);
            ValidateText(bill.BookingNumber, "BookingNumber", 200, issues);
            ValidateAmount(bill.TotalGrossWeightKg, "TotalGrossWeightKg", issues);
            if (bill.DateOfIssue.HasValue &&
                (bill.DateOfIssue.Value < SqlDateTime.MinValue.Value || bill.DateOfIssue.Value > SqlDateTime.MaxValue.Value))
                AddIssue(issues, BillWorkflowCodes.BillWriteDateOutOfRange, "DateOfIssue",
                    BillWorkflowMessages.BillWriteDateOutOfRange);
        }

        private static void ValidateContainers(BillOfLading bill, List<ValidationIssue> issues)
        {
            var containers = bill.Containers;
            if (containers == null || containers.Count > BillOfLadingJsonAdapter.MaxContainersPerBill)
            {
                AddIssue(issues, BillWorkflowCodes.InvalidContainers, "Containers", BillWorkflowMessages.InvalidContainers);
                return;
            }

            var numbers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int index = 0; index < containers.Count; index++)
                ValidateContainer(containers[index], index, numbers, issues);
            if (containers.Count > 0 && containers.All(container => container != null))
                ValidateTotals(bill, issues);
        }

        private static void ValidateContainer(Container container, int index, HashSet<string> numbers,
            List<ValidationIssue> issues)
        {
            var field = "Containers[" + index.ToString(CultureInfo.InvariantCulture) + "]";
            if (container == null)
            {
                AddIssue(issues, BillWorkflowCodes.InvalidContainers, field, BillWorkflowMessages.InvalidContainers);
                return;
            }

            ValidateText(container.ContainerNo, field + ".ContainerNo", 50, issues,
                BillWorkflowMessages.ContainerNumberRequired);
            ValidateText(container.SealNo, field + ".SealNo", 15, issues);
            if (!string.IsNullOrWhiteSpace(container.ContainerNo) && !numbers.Add(container.ContainerNo.Trim()))
                AddIssue(issues, BillWorkflowCodes.DuplicateBillContainer, field + ".ContainerNo",
                    BillWorkflowMessages.DuplicateBillContainer);
            if (container.Packages.HasValue && container.Packages.Value < 0)
                AddIssue(issues, BillWorkflowCodes.BillWritePackagesOutOfRange, field + ".Packages",
                    BillWorkflowMessages.BillWritePackagesOutOfRange);
            ValidateAmount(container.GrossWeightKg, field + ".GrossWeightKg", issues);
            ValidateAmount(container.MeasurementCbm, field + ".MeasurementCbm", issues);
        }

        private static void ValidateTotals(BillOfLading bill, List<ValidationIssue> issues)
        {
            var containers = bill.Containers;
            // Only validate derived totals when every contributing value is known and valid.
            if (!bill.TotalGrossWeightKg.HasValue && containers.All(c => IsValidAmount(c.GrossWeightKg) && c.GrossWeightKg.HasValue))
                ValidateAmount(containers.Sum(c => c.GrossWeightKg.Value), "GrossWeight", issues);
            if (containers.All(c => IsValidAmount(c.MeasurementCbm) && c.MeasurementCbm.HasValue))
                ValidateAmount(containers.Sum(c => c.MeasurementCbm.Value), "Volume", issues);
            if (containers.All(c => c.Packages.HasValue && c.Packages.Value >= 0) &&
                containers.Sum(c => (long)c.Packages.Value) > int.MaxValue)
                AddIssue(issues, BillWorkflowCodes.BillWritePackagesOutOfRange, "NumberOfPackages",
                    BillWorkflowMessages.BillWritePackagesOutOfRange);
        }

        private static void ValidateText(string value, string field, int maximumLength,
            List<ValidationIssue> issues, string requiredMessage = null)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                if (requiredMessage != null)
                    AddIssue(issues, BillWorkflowCodes.BillWriteFieldRequired, field, requiredMessage);
                return;
            }
            if (value.Trim().Length > maximumLength)
                AddIssue(issues, BillWorkflowCodes.BillWriteTextTooLong, field,
                    string.Format(CultureInfo.InvariantCulture, BillWorkflowMessages.BillWriteTextTooLong, maximumLength));
        }

        private static void ValidateAmount(decimal? value, string field, List<ValidationIssue> issues)
        {
            if (!IsValidAmount(value))
                AddIssue(issues, BillWorkflowCodes.BillWriteAmountOutOfRange, field,
                    BillWorkflowMessages.BillWriteAmountOutOfRange);
        }

        private static bool IsValidAmount(decimal? value)
        {
            return !value.HasValue || (value.Value >= 0 && value.Value <= MaximumAmount &&
                decimal.Round(value.Value, 5) == value.Value);
        }

        private static void AddIssue(List<ValidationIssue> issues, string code, string field, string message)
        {
            issues.Add(new ValidationIssue { Code = code, FieldPath = field, Message = message });
        }
    }
}

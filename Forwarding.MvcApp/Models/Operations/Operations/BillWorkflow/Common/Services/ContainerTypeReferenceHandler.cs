using System;
using BillWorkflow.Common.Abstractions;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Validation;

namespace BillWorkflow.Common.Services
{
    public class ContainerTypeReferenceHandler : IReferenceHandler
    {
        private readonly IReferenceResolver resolver;
        private readonly IContainerTypeDirectory containerTypes;

        public ContainerTypeReferenceHandler(IReferenceResolver resolver, IContainerTypeDirectory containerTypes)
        {
            if (resolver == null) throw new ArgumentNullException("resolver");
            if (containerTypes == null) throw new ArgumentNullException("containerTypes");
            this.resolver = resolver;
            this.containerTypes = containerTypes;
        }

        public string ResolverKey { get { return ResolverKeys.ContainerType; } }

        public ReferenceMatchResult Resolve(BillLookupRequirement requirement, BillContext context, int userId)
        {
            return resolver.Resolve(requirement, context, userId);
        }

        public ReferenceOption GetById(int id, BillLookupRequirement requirement, BillContext context, int userId)
        {
            var containerType = containerTypes.GetById(id, context, userId);
            if (containerType == null) return null;
            return new ReferenceOption
            {
                Id = containerType.Id, Code = containerType.Code, Name = containerType.Name,
                LocalName = containerType.LocalName
            };
        }

        public ValidationIssue CreateNotAvailableIssue(string fieldPath)
        {
            return new ValidationIssue
            {
                Code = BillWorkflowCodes.ContainerTypeNotAvailable,
                FieldPath = fieldPath,
                Message = BillWorkflowMessages.ContainerTypeNotAvailable
            };
        }
    }
}
